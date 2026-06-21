import React, { useState, useRef } from 'react';
import { useTest } from '../context/TestContext';
import { motion } from 'framer-motion';
import { 
  User, Mail, Calendar, Edit3, Camera, Check, Circle, 
  Hash, Award, ShieldCheck
} from 'lucide-react';
import { profilePhotoSrc } from '../utils/profilePhotoSrc';
import {
  displayName,
  planLabel,
  profileCompletionPercent,
  countUnlockedBadges,
  loadPracticeAttempts,
} from '../utils/lsrwStats';
import { goToInterviewDashboard, isEmbeddedInInterview } from '../utils/interviewAuthNav';

const dash = (v) => (v != null && String(v).trim() !== '' ? String(v).trim() : '—');

const Profile = () => {
  const { state } = useTest();
  const fileInputRef = useRef(null);
  const [avatar, setAvatar] = useState(null);

  const readOnlyField = {
    padding: '0.875rem 1.25rem',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
    fontSize: '0.95rem',
    fontWeight: 500,
    background: '#f8fafc',
    color: '#1e293b',
    width: '100%',
  };

  const u = state.user || {};
  const practiceAttempts = loadPracticeAttempts();
  const assessmentCount = (state.history || []).length;
  const badgesCount = countUnlockedBadges(practiceAttempts);
  const photoFromAccount = profilePhotoSrc(u.photo);
  const avatarSrc = avatar || photoFromAccount;

  const profileSteps = [
    { text: 'Email on file', completed: Boolean(u.email) },
    { text: 'Phone on file', completed: Boolean(u.phone) },
    { text: 'LSRW assessment completed', completed: assessmentCount > 0 },
    { text: 'Profile photo', completed: Boolean(photoFromAccount) },
  ];

  const user = {
    name: displayName(u, state.userName),
    id: u.id ? `IAI-${u.id}` : '—',
    email: dash(u.email),
    phone: dash(u.phone),
    college: dash(u.college_name),
    branch: dash(u.branch),
    domain: dash(u.domain),
    year: dash(u.year),
    registerNo: dash(u.register_no),
    role: planLabel(u.plan_id),
    completion: profileCompletionPercent(u),
    assessments: assessmentCount,
    badges: badgesCount,
    joinDate: 'Interview.AI account',
  };

  const handleImageUpload = (e) => {
    const file = e.target.files[0];
    if (file) {
      setAvatar(URL.createObjectURL(file));
    }
  };

  return (
    <div className="profile-container fade-in" style={{ 
      padding: '2rem', 
      maxWidth: '1200px', 
      margin: '0 auto', 
      fontFamily: "'Inter', sans-serif",
      color: '#1e293b'
    }}>
      
      {/* 1. Header Banner */}
      <div style={{ 
        background: 'linear-gradient(135deg, #0044cc 0%, #002266 100%)', 
        borderRadius: '24px', 
        padding: '3rem', 
        position: 'relative', 
        overflow: 'hidden',
        color: '#fff',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: '2.5rem',
        boxShadow: '0 10px 25px -5px rgba(0, 34, 102, 0.4)'
      }}>
        {/* Background Decorative Patterns */}
        <div style={{ 
          position: 'absolute', 
          right: '-100px', 
          top: '-100px', 
          width: '400px', 
          height: '400px', 
          border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: '50%',
          zIndex: 1
        }}></div>
        <div style={{ 
          position: 'absolute', 
          right: '-50px', 
          top: '-50px', 
          width: '300px', 
          height: '300px', 
          border: '1px solid rgba(255,255,255,0.05)',
          borderRadius: '50%',
          zIndex: 1
        }}></div>
        <div style={{ 
          position: 'absolute', 
          right: '0', 
          top: '0', 
          width: '200px', 
          height: '200px', 
          border: '1px solid rgba(255,255,255,0.05)',
          borderRadius: '50%',
          zIndex: 1
        }}></div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '2rem', position: 'relative', zIndex: 2 }}>
          <div style={{ position: 'relative' }}>
            <div style={{ 
              width: '140px', 
              height: '140px', 
              borderRadius: '50%', 
              border: '4px solid rgba(255,255,255,0.3)',
              background: avatarSrc ? `url(${avatarSrc}) center/cover` : 'rgba(255,255,255,0.1)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden'
            }}>
              {!avatarSrc && <User size={60} color="#fff" />}
            </div>
            <button 
              onClick={() => fileInputRef.current?.click()}
              style={{
                position: 'absolute',
                bottom: '5px',
                right: '5px',
                background: '#fff',
                border: 'none',
                borderRadius: '50%',
                width: '36px',
                height: '36px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 4px 6px rgba(0,0,0,0.1)'
              }}
            >
              <Camera size={18} color="#3b82f6" />
            </button>
            <input type="file" ref={fileInputRef} hidden accept="image/*" onChange={handleImageUpload} />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <h1 style={{ fontSize: '2.25rem', fontWeight: 700, margin: 0 }}>{user.name}</h1>
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', opacity: 0.9, fontSize: '0.95rem' }}>
              <span>{user.role}</span>
              <span style={{ width: '4px', height: '4px', background: '#fff', borderRadius: '50%' }}></span>
              <span>ID: {user.id}</span>
            </div>
            <div style={{ display: 'flex', gap: '1.5rem', marginTop: '0.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem' }}>
                <Mail size={16} /> {user.email}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem' }}>
                <Calendar size={16} /> {user.joinDate}
              </div>
            </div>
          </div>
        </div>

        {isEmbeddedInInterview() && (
          <button
            type="button"
            style={{
              background: 'rgba(255,255,255,0.1)',
              border: '1px solid rgba(255,255,255,0.3)',
              color: '#fff',
              padding: '0.75rem 1.5rem',
              borderRadius: '12px',
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
              fontSize: '0.95rem',
              fontWeight: 600,
              cursor: 'pointer',
              backdropFilter: 'blur(10px)',
            }}
            onClick={goToInterviewDashboard}
          >
            <Edit3 size={18} /> Edit on Interview.AI
          </button>
        )}
      </div>

      {/* Main Content Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '2rem' }}>
        
        {/* Left Column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
          
          {/* Quick Overview Card */}
          <div className="card" style={{ 
            background: '#fff', 
            borderRadius: '20px', 
            padding: '2rem',
            boxShadow: '0 4px 20px rgba(0,0,0,0.03)',
            border: '1px solid #f1f5f9'
          }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '1.5rem', color: '#0f172a' }}>Quick Overview</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              {[
                { label: 'Plan', value: user.role, icon: ShieldCheck, color: '#3b82f6' },
                { label: 'Profile Complete', value: `${user.completion}%`, icon: Calendar, color: '#8b5cf6' },
                { label: 'LSRW Assessments', value: String(user.assessments), icon: Hash, color: '#10b981' },
                { label: 'Badges Earned', value: String(user.badges), icon: Award, color: '#f59e0b' }
              ].map((item, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                    <div style={{ 
                      width: '40px', 
                      height: '40px', 
                      borderRadius: '12px', 
                      background: `${item.color}10`, 
                      display: 'flex', 
                      alignItems: 'center', 
                      justifyContent: 'center' 
                    }}>
                      <item.icon size={20} color={item.color} />
                    </div>
                    <span style={{ fontSize: '0.9rem', color: '#64748b', fontWeight: 500 }}>{item.label}</span>
                  </div>
                  <span style={{ fontSize: '0.9rem', fontWeight: 700, color: i === 0 ? '#3b82f6' : '#1e293b' }}>{item.value}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Profile Completion Card */}
          <div className="card" style={{ 
            background: '#fff', 
            borderRadius: '20px', 
            padding: '2rem',
            boxShadow: '0 4px 20px rgba(0,0,0,0.03)',
            border: '1px solid #f1f5f9'
          }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '2rem', color: '#0f172a' }}>Profile Completion</h3>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '2.5rem' }}>
              <div style={{ position: 'relative', width: '110px', height: '110px' }}>
                <svg width="110" height="110" viewBox="0 0 100 100">
                  <circle cx="50" cy="50" r="45" fill="none" stroke="#f1f5f9" strokeWidth="6" />
                  <motion.circle 
                    cx="50" cy="50" r="45" fill="none" stroke="#2563eb" strokeWidth="6"
                    strokeDasharray="283"
                    initial={{ strokeDashoffset: 283 }}
                    animate={{ strokeDashoffset: 283 - (283 * user.completion) / 100 }}
                    transition={{ duration: 1.5, ease: "easeOut" }}
                    strokeLinecap="round"
                    style={{ transform: 'rotate(-90deg)', transformOrigin: '50% 50%' }}
                  />
                </svg>
                <div style={{ 
                  position: 'absolute', 
                  inset: 0, 
                  display: 'flex', 
                  alignItems: 'center', 
                  justifyContent: 'center',
                  fontSize: '1.75rem',
                  fontWeight: 800,
                  color: '#1e293b'
                }}>
                  {user.completion}%
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {profileSteps.map((step, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                  {step.completed ? (
                    <Check size={16} color="#10b981" strokeWidth={3} />
                  ) : (
                    <Circle size={16} color="#cbd5e1" />
                  )}
                  <span style={{ fontSize: '0.9rem', color: step.completed ? '#1e293b' : '#64748b', fontWeight: 500 }}>
                    {step.text}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: Profile Information Form */}
        <div style={{ 
          background: '#fff', 
          borderRadius: '24px', 
          padding: '2.5rem',
          boxShadow: '0 4px 20px rgba(0,0,0,0.03)',
          border: '1px solid #f1f5f9'
        }}>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 700, marginBottom: '0.5rem', color: '#0f172a' }}>Profile Information</h2>
          <p style={{ color: '#64748b', fontSize: '0.95rem', marginBottom: '2.5rem' }}>
            {isEmbeddedInInterview()
              ? 'Synced from your Interview.AI account. Edit details on the main dashboard.'
              : 'Your account details.'}
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2rem' }}>
            {[
              { label: 'Full Name', value: user.name },
              { label: 'Email Address', value: user.email },
              { label: 'Phone Number', value: user.phone },
              { label: 'Register No.', value: user.registerNo },
              { label: 'College', value: user.college },
              { label: 'Branch', value: user.branch },
              { label: 'Domain', value: user.domain },
              { label: 'Year', value: user.year },
            ].map((field) => (
              <div key={field.label} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748b' }}>{field.label}</label>
                <input type="text" readOnly value={field.value} style={readOnlyField} />
              </div>
            ))}
          </div>

          {isEmbeddedInInterview() && (
            <div style={{ marginTop: '2.5rem' }}>
              <button
                type="button"
                style={{
                  padding: '0.875rem 2.5rem',
                  borderRadius: '12px',
                  border: 'none',
                  background: '#2563eb',
                  color: '#fff',
                  fontSize: '0.95rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.75rem',
                }}
                onClick={goToInterviewDashboard}
              >
                <Edit3 size={18} /> Update on Interview.AI
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Profile;
