import React from "react";
import { BrowserRouter, Routes, Route, Navigate, Outlet } from "react-router-dom";

import Structure from './pages/Structure';
import Home from "./pages/Home";
import Dashboard from "./pages/Dashboard";
import Login from "./pages/Login";
import Faculty from "./pages/Faculty";
import Subjects from "./pages/Subjects";
import Rooms from "./pages/Rooms";
import Sections from "./pages/Sections";
import Timetable from "./pages/Timetable";
import Labs from "./pages/Labs";  // ← ADD THIS
import Admin from "./pages/Admin";
import AdditionalTimetable from './pages/AdditionalTimetable';
import FacultyTimetable from "./pages/FacultyTimetable";
import ChangePassword from "./pages/ChangePassword";
import ProfileMenu from "./components/ProfileMenu";
import Sidebar, { EXPANDED_WIDTH, COLLAPSED_WIDTH } from "./components/Sidebar";
import { useNavigate } from "react-router-dom";

// ─────────────────────────────────────────────────────────────────────────────
// TOP BAR — Schedulo + current page name (left), Logout (right). Shared
// across every layout below instead of duplicated per page.
// ─────────────────────────────────────────────────────────────────────────────
const PAGE_TITLES = {};

function TopBar() {
  const navigate = useNavigate();
  const userEmail = localStorage.getItem("userEmail");
  const [isMobile, setIsMobile] = React.useState(() => typeof window !== "undefined" && window.innerWidth < 900);

  React.useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 900);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const handleLogout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("role");
    localStorage.removeItem("userRole");
    localStorage.removeItem("user");
    localStorage.removeItem("isAuthenticated");
    localStorage.removeItem("userEmail");
    navigate("/login", { replace: true });
  };

  return (
    <div style={{
      height: "64px", flexShrink: 0,
      display: "flex", alignItems: "center", justifyContent: "space-between",
      padding: "0 24px",
      background: "rgba(255,255,255,0.03)",
      borderBottom: "1px solid rgba(255,255,255,0.07)",
      fontFamily: "Sora, sans-serif",
      position: "relative",
    }}>
      <div style={{ fontSize: "14px", color: "#F0EDE8", fontWeight: "600", fontFamily: "Sora,sans-serif", animation: "topbarSlideIn 0.6s ease-out", display: "flex", alignItems: "center", gap: "10px" }}>
        {isMobile && (
          <button
            type="button"
            aria-label="Open navigation menu"
            onClick={() => window.dispatchEvent(new CustomEvent("sidebar-mobile-open"))}
            style={{
              background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)",
              color: "#F0EDE8", borderRadius: "6px", padding: "5px 9px", cursor: "pointer", fontSize: "15px",
            }}
          >☰</button>
        )}
        <span>👋</span><span>Welcome to Schedulo</span>
      </div>

      {userEmail && <ProfileMenu onLogout={handleLogout} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// AUTHENTICATED LAYOUT — any logged-in role (admin, faculty, or user)
function AuthenticatedLayout() {
  const isAuthenticated = localStorage.getItem("isAuthenticated") === "true" && !!localStorage.getItem("token");
  const [collapsed, setCollapsed] = React.useState(() => localStorage.getItem("sidebarCollapsed") === "true");
  const [isMobile, setIsMobile] = React.useState(() => typeof window !== "undefined" && window.innerWidth < 900);

  React.useEffect(() => {
    const handler = (e) => setCollapsed(e.detail.collapsed);
    const onResize = () => setIsMobile(window.innerWidth < 900);
    window.addEventListener("sidebar-toggle", handler);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("sidebar-toggle", handler);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (mustChangePassword()) {
    return <ChangePassword />;
  }

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: "#0A0C12" }}>
      <Sidebar />
      <div style={{
        flex: 1,
        marginLeft: isMobile ? 0 : (collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH),
        minWidth: 0,
        minHeight: "100vh",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        transition: "margin-left 0.2s ease",
      }}>
        <TopBar />
        <Outlet />
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PROTECTED LAYOUT — checks token for admin-only pages
function ProtectedLayout() {
  const isAuthenticated = localStorage.getItem("isAuthenticated") === "true" && !!localStorage.getItem("token");
  const userRole = localStorage.getItem("userRole");
  const [collapsed, setCollapsed] = React.useState(() => localStorage.getItem("sidebarCollapsed") === "true");
  const [isMobile, setIsMobile] = React.useState(() => typeof window !== "undefined" && window.innerWidth < 900);

  React.useEffect(() => {
    const handler = (e) => setCollapsed(e.detail.collapsed);
    const onResize = () => setIsMobile(window.innerWidth < 900);
    window.addEventListener("sidebar-toggle", handler);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("sidebar-toggle", handler);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  if (!isAuthenticated || !["admin", "coordinator"].includes(userRole)) {
    return <Navigate to="/login" replace />;
  }

  if (mustChangePassword()) {
    return <ChangePassword />;
  }

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: "#0A0C12" }}>
      <Sidebar />
      <div style={{
        flex: 1,
        marginLeft: isMobile ? 0 : (collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH),
        minWidth: 0,
        minHeight: "100vh",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        transition: "margin-left 0.2s ease",
      }}>
        <TopBar />
        <Outlet />
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// APP
const mustChangePassword = () => {
  try { return JSON.parse(localStorage.getItem("user") || "{}").must_change_password === true; }
  catch { return false; }
};

function AdminOnly({ children }) {
  return localStorage.getItem("userRole") === "admin" ? children : <Navigate to="/dashboard" replace />;
}

function EditorOnly({ children }) {
  return ["admin", "coordinator"].includes(localStorage.getItem("userRole"))
    ? children
    : <Navigate to="/dashboard" replace />;
}

function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public - No sidebar */}
        <Route path="/" element={<Home />} />  {/* ← Keep only this */}
        <Route path="/login" element={<Login />} />

        {/* Protected routes - Admin & Coordinator with sidebar */}
        <Route element={<ProtectedLayout />}>
          <Route path="/structure" element={<AdminOnly><Structure /></AdminOnly>} />
          <Route path="/timetable" element={<EditorOnly><Timetable /></EditorOnly>} />
          <Route path="/faculty-timetable" element={<EditorOnly><FacultyTimetable /></EditorOnly>} />
          <Route path="/faculty" element={<EditorOnly><Faculty /></EditorOnly>} />
          <Route path="/subjects" element={<EditorOnly><Subjects /></EditorOnly>} />
          <Route path="/labs" element={<EditorOnly><Labs /></EditorOnly>} />
          <Route path="/rooms" element={<EditorOnly><Rooms /></EditorOnly>} />
          <Route path="/sections" element={<EditorOnly><Sections /></EditorOnly>} />
          <Route path="/admin" element={<AdminOnly><Admin /></AdminOnly>} />
          <Route path="/additional-timetable" element={<EditorOnly><AdditionalTimetable /></EditorOnly>} />
        </Route>

        {/* Any authenticated role - Admin, Faculty, or User */}
        <Route element={<AuthenticatedLayout />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/my-timetable" element={<FacultyTimetable restrictToSelf />} />
        </Route>

        {/* Catch all - redirect to home */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;