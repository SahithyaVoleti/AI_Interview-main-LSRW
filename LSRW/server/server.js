import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import pool from './db.js';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 5001;
const HOST = process.env.HOST || '0.0.0.0';

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(express.json({ limit: '2mb' }));

const initializeDb = async () => {
  try {
    const client = await pool.connect();
    const dbUrl = process.env.DATABASE_URL || 'UNDEFINED';
    const redactedUrl = dbUrl.replace(/:([^@]+)@/, ':****@');
    console.log(`✅ PostgreSQL connected: ${redactedUrl}`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        first_name VARCHAR(100) NOT NULL,
        last_name VARCHAR(100) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        college_name VARCHAR(255) NOT NULL,
        year VARCHAR(50) NOT NULL,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS lsrw_attempts (
        id SERIAL PRIMARY KEY,
        attempt_id VARCHAR(64) UNIQUE NOT NULL,
        interview_user_id INTEGER,
        user_email VARCHAR(255),
        user_name VARCHAR(255),
        overall_score NUMERIC(6, 2),
        section_scores JSONB,
        report JSONB NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_lsrw_attempts_user_email
        ON lsrw_attempts (user_email);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_lsrw_attempts_interview_user
        ON lsrw_attempts (interview_user_id);
    `);

    console.log('✅ Tables ready (users, lsrw_attempts).');
    client.release();
  } catch (err) {
    const dbUrl = process.env.DATABASE_URL || 'UNDEFINED';
    const redactedUrl = dbUrl.replace(/:([^@]+)@/, ':****@');
    console.error('❌ Database error:', err.message);
    console.log(`⚠️  DATABASE_URL=${redactedUrl}`);
  }
};

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'lsrw-api',
    port: PORT,
    message: 'LSRW backend is running',
  });
});

/** Save completed LSRW assessment (used by embedded Interview.AI /lsrw). */
app.post('/api/attempts', async (req, res) => {
  try {
    const {
      attemptId,
      interviewUserId,
      userEmail,
      userName,
      report,
    } = req.body;

    if (!attemptId || !report) {
      return res.status(400).json({ error: 'attemptId and report are required' });
    }

    const overallScore = report.overallScore ?? report.overall_score ?? null;
    const sectionScores = report.sectionScores ?? report.section_scores ?? null;

    const result = await pool.query(
      `INSERT INTO lsrw_attempts (
        attempt_id, interview_user_id, user_email, user_name,
        overall_score, section_scores, report
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (attempt_id) DO UPDATE SET
        interview_user_id = EXCLUDED.interview_user_id,
        user_email = EXCLUDED.user_email,
        user_name = EXCLUDED.user_name,
        overall_score = EXCLUDED.overall_score,
        section_scores = EXCLUDED.section_scores,
        report = EXCLUDED.report
      RETURNING id, attempt_id, overall_score, created_at`,
      [
        attemptId,
        interviewUserId ?? null,
        userEmail ?? null,
        userName ?? null,
        overallScore,
        sectionScores ? JSON.stringify(sectionScores) : null,
        JSON.stringify(report),
      ]
    );

    res.status(201).json({
      status: 'success',
      attempt: result.rows[0],
    });
  } catch (error) {
    console.error('Save attempt error:', error.message);
    res.status(500).json({ error: 'Failed to save attempt', details: error.message });
  }
});

app.get('/api/attempts', async (req, res) => {
  try {
    const { user_id: userId, email, limit = '10' } = req.query;
    const take = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 50);

    let result;
    if (userId) {
      result = await pool.query(
        `SELECT id, attempt_id, interview_user_id, user_email, user_name,
                overall_score, section_scores, report, created_at
         FROM lsrw_attempts
         WHERE interview_user_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [userId, take]
      );
    } else if (email) {
      result = await pool.query(
        `SELECT id, attempt_id, interview_user_id, user_email, user_name,
                overall_score, section_scores, report, created_at
         FROM lsrw_attempts
         WHERE LOWER(user_email) = LOWER($1)
         ORDER BY created_at DESC
         LIMIT $2`,
        [String(email).trim(), take]
      );
    } else {
      return res.status(400).json({ error: 'Provide user_id or email query param' });
    }

    res.json({ status: 'success', attempts: result.rows });
  } catch (error) {
    console.error('List attempts error:', error.message);
    res.status(500).json({ error: 'Failed to list attempts' });
  }
});

app.get('/api/attempts/:attemptId', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM lsrw_attempts WHERE attempt_id = $1`,
      [req.params.attemptId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Attempt not found' });
    }
    res.json({ status: 'success', attempt: result.rows[0] });
  } catch (error) {
    console.error('Get attempt error:', error.message);
    res.status(500).json({ error: 'Failed to fetch attempt' });
  }
});

// Legacy local-auth routes (standalone Vite testing only; Interview.AI uses Flask /api/auth/*)
app.post('/api/signup', async (req, res) => {
  try {
    const { firstName, lastName, email, collegeName, year, password } = req.body;
    if (!firstName || !lastName || !email || !password) {
      return res.status(400).json({ error: 'Please provide all required fields' });
    }
    const userExists = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userExists.rows.length > 0) {
      return res.status(400).json({ error: 'User with this email already exists' });
    }
    const newUser = await pool.query(
      `INSERT INTO users (first_name, last_name, email, college_name, year, password)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, first_name, last_name, email`,
      [firstName, lastName, email, collegeName, year, password]
    );
    res.status(201).json({ message: 'Account created successfully', user: newUser.rows[0] });
  } catch (error) {
    console.error('Signup error:', error.message);
    res.status(500).json({ error: 'Server error while creating account' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const cleanEmail = email.toLowerCase().trim();
    const cleanPassword = password.trim();
    const user = await pool.query(
      'SELECT * FROM users WHERE LOWER(email) = $1 AND password = $2',
      [cleanEmail, cleanPassword]
    );
    if (user.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    res.json({
      message: 'Login successful',
      user: {
        id: user.rows[0].id,
        firstName: user.rows[0].first_name,
        lastName: user.rows[0].last_name,
        email: user.rows[0].email,
      },
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal Server Error during login', details: error.message });
  }
});

app.listen(PORT, HOST, async () => {
  console.log(`🚀 LSRW API http://${HOST}:${PORT}`);
  await initializeDb();
});
