"use client";

import React, { createContext, useState, useContext, useEffect } from 'react';
import { profilePhotoSrc } from '@/lib/profilePhotoSrc';
import { getApiUrl } from '@/lib/apiBase';
import { clearToken, getAuthHeaders } from '@/lib/authToken';
import { ensureAuthSessionToken } from '@/lib/ensureAuthToken';

type User = {
    id: number;
    name: string;
    email: string;
    phone: string;
    college_name?: string;
    branch?: string;
    domain?: string;
    register_no?: string;
    photo?: string;
    resume_path?: string;
    role: string;
    year?: string;
    is_premium?: number;
    plan_id?: number;
    interviews_remaining?: number;
    resume_score?: number;
    resume_feedback?: string;
};

/** Ensure stored profile photo works as an <img src> (raw base64 → data URL). */
function withDisplayablePhoto<T extends { photo?: string }>(u: T): T {
  if (!u?.photo?.trim()) return u;
  const fixed = profilePhotoSrc(u.photo);
  if (!fixed || fixed === u.photo) return u;
  return { ...u, photo: fixed };
}

type AuthContextType = {
    user: User | null;
    loading: boolean;
    login: (userData: User) => void;
    logout: () => void;
    updateUser: (userData: User) => void;
};

const AuthContext = createContext<AuthContextType>({
    user: null,
    loading: true,
    login: () => { },
    logout: () => { },
    updateUser: () => { },
});

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
    const [user, setUser] = useState<User | null>(null);
    const [loading] = useState(false);

    useEffect(() => {
        if (typeof window !== 'undefined') {
            const stored = localStorage.getItem('user_session');
            if (stored) {
                try {
                    const parsed = withDisplayablePhoto(JSON.parse(stored));
                    setUser(parsed);
                    void ensureAuthSessionToken(parsed);
                } catch {
                    setUser(null);
                }
            }
        }
        
        const handleStorageChange = (event: StorageEvent) => {
            if (event.key === 'user_session' || event.key === 'admin_session') {
                if (event.newValue === null) {
                    setUser(null);
                    if (window.location.pathname !== '/' && !window.location.pathname.includes('login')) {
                        window.location.href = '/';
                    }
                } else if (event.key === 'user_session') {
                    try {
                        setUser(withDisplayablePhoto(JSON.parse(event.newValue)));
                    } catch (e) {
                        console.error("Failed to sync user session across tabs", e);
                    }
                }
            }
        };

        window.addEventListener('storage', handleStorageChange);

        return () => {
            window.removeEventListener('storage', handleStorageChange);
        };
    }, []);

    const login = (userData: User) => {
        const u = withDisplayablePhoto(userData);
        setUser(u);
        localStorage.setItem('user_session', JSON.stringify(u));
    };

    const logout = () => {
        setUser(null);
        localStorage.removeItem('user_session');
        localStorage.removeItem('admin_session');
        localStorage.removeItem('resume_uploaded');
        clearToken();

        fetch(getApiUrl('/api/auth/logout'), {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        }).catch(() => {});

        window.location.href = '/';
    };

    const updateUser = (userData: User) => {
        const u = withDisplayablePhoto(userData);
        setUser(u);
        try {
            localStorage.setItem('user_session', JSON.stringify(u));
        } catch (e) {
            console.error("LocalStorage Update Failed (Quota likely exceeded):", e);
            if (u.photo) {
                const { photo, ...rest } = u;
                localStorage.setItem('user_session', JSON.stringify(rest));
            }
        }
    };

    return (
        <AuthContext.Provider value={{ user, loading, login, logout, updateUser }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext);
