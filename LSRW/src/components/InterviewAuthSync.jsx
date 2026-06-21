import { useEffect, useRef } from "react";
import { useTest } from "../context/TestContext";

function mapInterviewUser(user) {
  if (!user) return null;
  const parts = String(user.name || "Candidate").trim().split(/\s+/);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    firstName: parts[0] || "Candidate",
    lastName: parts.slice(1).join(" ") || "",
    phone: user.phone || "",
    college_name: user.college_name || "",
    branch: user.branch || "",
    domain: user.domain || "",
    year: user.year || "",
    register_no: user.register_no || "",
    photo: user.photo || "",
    plan_id: user.plan_id,
    role: user.role || "candidate",
    interviews_remaining: user.interviews_remaining,
    resume_score: user.resume_score,
  };
}

/**
 * When opened from Interview.AI (/lsrw), reuse the platform login session.
 */
export default function InterviewAuthSync({ interviewUser, embeddedInInterview = false }) {
  const { loginUser, setHasEntered } = useTest();
  const enteredRef = useRef(false);

  const userId = interviewUser?.id;
  const userEmail = interviewUser?.email;
  const userName = interviewUser?.name;
  const userPhone = interviewUser?.phone;
  const userPhoto = interviewUser?.photo;
  const userPlan = interviewUser?.plan_id;

  useEffect(() => {
    const mapped = mapInterviewUser(interviewUser);
    if (!mapped) return;
    loginUser(mapped);
    if (embeddedInInterview && !enteredRef.current) {
      enteredRef.current = true;
      setHasEntered(true);
    }
  }, [
    userId,
    userEmail,
    userName,
    userPhone,
    userPhoto,
    userPlan,
    embeddedInInterview,
    loginUser,
    setHasEntered,
  ]);

  return null;
}
