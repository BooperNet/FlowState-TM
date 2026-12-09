import React, { useEffect } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import GitHubFileLoader from './integrations/github/GitHubFileLoader';
import { ToastProvider } from './contexts/ToastContext';
import { TutorialProvider } from './contexts/TutorialContext';
import ToastContainer from './components/toast/ToastContainer';
import { EditorPage, HomePage, SharePage } from './pages/pages';
import './App.css';

export function initialDarkMode(): boolean {
  const saved = localStorage.getItem('darkMode');
  return saved ? JSON.parse(saved) : window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export default function App(): React.JSX.Element {
  // Apply the saved theme before any page renders; the editor owns the toggle.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', initialDarkMode() ? 'dark' : 'light');
  }, []);

  return (
    <ToastProvider>
      <TutorialProvider>
        <ToastContainer />
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/m/:id" element={<EditorPage />} />
          <Route path="/s/:token" element={<SharePage />} />
          <Route path="/github/:owner/:repo/:filename" element={<GitHubFileLoader />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </TutorialProvider>
    </ToastProvider>
  );
}
