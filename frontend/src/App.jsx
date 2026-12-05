import React, { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import ProfileMenu from "./components/ProfileMenu";
import Sidebar, { EXPANDED_WIDTH, COLLAPSED_WIDTH } from "./components/Sidebar";
import { ToastProvider } from "./components/ui/ToastProvider";
import { clearAuthStorage, readStoredUser } from "./utils/formatters";

const Structure = lazy(() => import("./pages/Structure"));
const Home = lazy(() => import("./pages/Home"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Login = lazy(() => import("./pages/Login"));
const Faculty = lazy(() => import("./pages/Faculty"));
const Subjects = lazy(() => import("./pages/Subjects"));
const Rooms = lazy(() => import("./pages/Rooms"));
const Sections = lazy(() => import("./pages/Sections"));
const Timetable = lazy(() => import("./pages/Timetable"));
const Labs = lazy(() => import("./pages/Labs"));
const Admin = lazy(() => import("./pages/Admin"));
const AdditionalTimetable = lazy(() => import("./pages/AdditionalTimetable"));
const FacultyTimetable = lazy(() => import("./pages/FacultyTimetable"));
const ChangePassword = lazy(() => import("./pages/ChangePassword"));

const PAGE_TITLES = {
  "/dashboard": "Dashboard",
  "/structure": "Structure Designer",
  "/faculty": "Faculty",
  "/subjects": "Subjects",
  "/labs": "Labs",
  "/rooms": "Rooms",
  "/sections": "Sections",
  "/timetable": "Timetable Studio",
  "/faculty-timetable": "Faculty Timetables",
  "/my-timetable": "My Timetable",
  "/additional-timetable": "Additional Classes",
  "/admin": "Admin Portal",
};

function ScrollToTop() {
  const { pathname } = useLocation();
  React.useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function PageFallback() {
  return (
    <div style={{
      minHeight: "60vh",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: "12px",
      color: "#94A3B8",
      fontFamily: "var(--font-body, Sora, sans-serif)",
      fontSize: "13px",
    }}>
      <div style={{
        width: "32px",
        height: "32px",
        borderRadius: "50%",
        border: "3px solid rgba(234,179,8,0.2)",
        borderTopColor: "#EAB308",
        animation: "spin 0.7s linear infinite",
      }} />
      <span>Loading workspace…</span>
    </div>
  );
}

function TopBar() {
  const { pathname } = useLocation();
  const pageTitle = PAGE_TITLES[pathname];
  const handleLogout = () => {
    clearAuthStorage();
    window.location.href = "/login";
  };

  const [isNarrow, setIsNarrow] = React.useState(() => typeof window !== "undefined" && window.innerWidth < 900);
  React.useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 900);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return (
    <header
      className="app-topbar no-print"
      style={{
        height: "64px",
        boxSizing: "border-box",
        background: "rgba(15,17,23,0.92)",
        backdropFilter: "blur(20px)",
        WebkitBackdropFilter: "blur(20px)",
        borderBottom: "1px solid rgba(255,255,255,0.07)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: isNarrow ? "0 14px" : "0 24px",
        position: "sticky",
        top: 0,
        zIndex: 100,
        flexShrink: 0,
        gap: "12px",
        fontFamily: "var(--font-body, Sora, sans-serif)",
        animation: "topbarSlideIn 0.4s ease-out",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
        {isNarrow && (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("sidebar-mobile-open"))}
            aria-label="Open navigation menu"
            style={{
              background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.12)",
              color: "#EAB308",
              borderRadius: "8px",
              width: "36px",
              height: "36px",
              fontSize: "17px",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            ☰
          </button>
        )}
        <div style={{ minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          <span style={{ fontSize: "13px", fontWeight: "700", color: "#F0EDE8" }}>
            NexusSchedule
          </span>
          {pageTitle && (
            <span style={{ fontSize: "13px", fontWeight: "500", color: "#94A3B8" }}>
              {" "}· {pageTitle}
            </span>
          )}
        </div>
      </div>

      <ProfileMenu onLogout={handleLogout} />
    </header>
  );
}

const mustChangePassword = () => readStoredUser().must_change_password === true;

function AppLayout({ requireEditor = false }) {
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

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }
  if (requireEditor && !["admin", "coordinator"].includes(userRole)) {
    return <Navigate to="/dashboard" replace />;
  }
  if (mustChangePassword()) {
    return (
      <Suspense fallback={<PageFallback />}>
        <ChangePassword />
      </Suspense>
    );
  }

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: "#0A0C12" }}>
      <Sidebar />
      <div
        className="app-main-content"
        style={{
          flex: 1,
          marginLeft: isMobile ? 0 : (collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH),
          minWidth: 0,
          minHeight: "100vh",
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          transition: "margin-left 0.2s ease",
        }}
      >
        <TopBar />
        <Suspense fallback={<PageFallback />}>
          <Outlet />
        </Suspense>
      </div>
    </div>
  );
}

function AdminOnly({ children }) {
  return localStorage.getItem("userRole") === "admin" ? children : <Navigate to="/dashboard" replace />;
}

function App() {
  return (
    <ToastProvider>
      <BrowserRouter>
        <ScrollToTop />
        <Routes>
          {/* Public - No sidebar */}
          <Route path="/" element={<Suspense fallback={<PageFallback />}><Home /></Suspense>} />
          <Route path="/login" element={<Suspense fallback={<PageFallback />}><Login /></Suspense>} />

          {/* Protected routes - Admin & Coordinator with sidebar */}
          <Route element={<AppLayout requireEditor />}>
            <Route path="/structure" element={<AdminOnly><Structure /></AdminOnly>} />
            <Route path="/timetable" element={<Timetable />} />
            <Route path="/faculty-timetable" element={<FacultyTimetable />} />
            <Route path="/faculty" element={<Faculty />} />
            <Route path="/subjects" element={<Subjects />} />
            <Route path="/labs" element={<Labs />} />
            <Route path="/rooms" element={<Rooms />} />
            <Route path="/sections" element={<Sections />} />
            <Route path="/admin" element={<AdminOnly><Admin /></AdminOnly>} />
            <Route path="/additional-timetable" element={<AdditionalTimetable />} />
          </Route>

          {/* Any authenticated role - Admin, Coordinator, Faculty, or User */}
          <Route element={<AppLayout />}>
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/my-timetable" element={<FacultyTimetable restrictToSelf />} />
          </Route>

          {/* Catch all - redirect to home */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ToastProvider>
  );
}

export default App;
