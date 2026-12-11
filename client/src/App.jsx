import { useMemo } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import AppShell from './components/AppShell.jsx';
import Analytics from './pages/Analytics.jsx';
import Assignments from './pages/Assignments.jsx';
import RequireAuth from './components/RequireAuth.jsx';
import { NoAccess } from './components/States.jsx';
import AiUsage from './pages/AiUsage.jsx';
import AcceptInvite from './pages/auth/AcceptInvite.jsx';
import ForgotPassword from './pages/auth/ForgotPassword.jsx';
import Login from './pages/auth/Login.jsx';
import SetNewPassword from './pages/auth/SetNewPassword.jsx';
import CoursePage from './pages/CoursePage.jsx';
import Courses from './pages/Courses.jsx';
import Home from './pages/Home.jsx';
import LearnCourse from './pages/LearnCourse.jsx';
import LearnLesson from './pages/LearnLesson.jsx';
import LessonEditor from './pages/LessonEditor.jsx';
import MediaHub from './pages/MediaHub.jsx';
import People from './pages/People.jsx';
import Questions from './pages/Questions.jsx';
import Teams from './pages/Teams.jsx';
import { takeHashToken } from './hashToken.js';

function Reset() {
  // Decide once per navigation, so clearing a spent token does not swap the screen under the user.
  const location = useLocation();
  const token = useMemo(() => takeHashToken(), [location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return token ? <SetNewPassword /> : <ForgotPassword />;
}

function NotFound() {
  return <NoAccess />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/invite" element={<AcceptInvite />} />
      <Route path="/reset" element={<Reset />} />
      <Route element={<RequireAuth><AppShell /></RequireAuth>}>
        <Route index element={<Home />} />
        <Route path="courses" element={<Courses />} />
        <Route path="courses/:courseId" element={<LearnCourse />} />
        <Route path="lessons/:lessonId" element={<LearnLesson />} />
        <Route path="teams" element={<Teams />} />
        <Route path="manage" element={<MediaHub />} />
        <Route path="manage/courses/:courseId" element={<CoursePage />} />
        <Route path="manage/lessons/:lessonId" element={<LessonEditor />} />
        <Route path="assignments" element={<Assignments />} />
        <Route path="progress" element={<Analytics />} />
        <Route path="questions" element={<Questions />} />
        <Route path="settings/people" element={<People />} />
        <Route path="settings/ai-usage" element={<AiUsage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
