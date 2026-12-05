import React, { useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";

const NAV_ITEMS = [
  { label: "Dashboard", icon: "▣", path: "/dashboard", access: "all" },
  { label: "My Timetable", icon: "🗓", path: "/my-timetable", access: "faculty" },
  { label: "Structure", icon: "🏗️", path: "/structure", access: "admin" },
  { label: "Faculty", icon: "👤", path: "/faculty", access: "editor" },
  { label: "Subjects", icon: "📚", path: "/subjects", access: "editor" },
  { label: "Sections", icon: "🗂", path: "/sections", access: "editor" },
  { label: "Rooms", icon: "🏫", path: "/rooms", access: "editor" },
  { label: "Labs", icon: "🔬", path: "/labs", access: "editor" },
  { label: "Timetable", icon: "📅", path: "/timetable", access: "editor" },
  { label: "Additional Timetable", icon: "📝", path: "/additional-timetable", access: "editor" },
  { label: "Faculty Timetable", icon: "👨‍🏫", path: "/faculty-timetable", access: "editor" },
  { label: "Admin", icon: "⚙", path: "/admin", access: "admin" },
];

const EXPANDED_WIDTH = "220px";
const COLLAPSED_WIDTH = "68px";

export default function Sidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const user = (() => {
    try {
      const userRaw = localStorage.getItem("user");
      return userRaw ? JSON.parse(userRaw) : {};
    } catch {
      return {};
    }
  })();
  const role = localStorage.getItem("userRole");
  const isAdmin = role === "admin";
  // "My Timetable" is visible to plain faculty accounts, and to admins
  // who are also linked to a faculty record (e.g. a department head).
  const canSeeMyTimetable = role === "faculty" || ((isAdmin || role === "coordinator") && !!user.faculty_id);

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("sidebarCollapsed") === "true");
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.innerWidth < 900);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onResize = () => {
      const mobile = window.innerWidth < 900;
      setIsMobile(mobile);
      if (!mobile) setMobileOpen(false);
    };
    const onMobileOpen = () => setMobileOpen(true);
    window.addEventListener("resize", onResize);
    window.addEventListener("sidebar-mobile-open", onMobileOpen);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("sidebar-mobile-open", onMobileOpen);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("sidebarCollapsed", collapsed ? "true" : "false");
    window.dispatchEvent(new CustomEvent("sidebar-toggle", { detail: { collapsed } }));
  }, [collapsed]);

  const effectiveCollapsed = isMobile ? false : collapsed;
  const width = effectiveCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH;

  return (
    <>
      {isMobile && mobileOpen && (
        <div
          onClick={() => setMobileOpen(false)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 99 }}
        />
      )}
    <aside style={{
      width, flexShrink: 0,
      background: "#0F1117",
      borderRight: "1px solid rgba(255,255,255,0.07)",
      display: "flex", flexDirection: "column",
      position: "fixed", top: 0, left: 0,
      height: "100vh", zIndex: 100,
      transform: isMobile && !mobileOpen ? "translateX(-100%)" : "translateX(0)",
      transition: "width 0.2s ease, transform 0.2s ease",
      overflow: "hidden",
    }}>
      {/* Logo + name — fixed 64px height, matches TopBar height exactly */}
      <div style={{
        height: "64px", boxSizing: "border-box",
        padding: effectiveCollapsed ? "0 14px" : "0 20px",
        borderBottom: "1px solid rgba(255,255,255,0.07)",
        display: "flex", alignItems: "center",
        justifyContent: effectiveCollapsed ? "center" : "space-between",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", overflow: "hidden" }}>
          <div style={{
            width: "32px", height: "32px", borderRadius: "8px",
            background: "#EAB308", display: "flex", alignItems: "center",
            justifyContent: "center", fontSize: "16px", flexShrink: 0,
          }}>▣</div>
          {!effectiveCollapsed && (
            <div style={{ whiteSpace: "nowrap" }}>
              <div style={{ fontWeight: "700", fontSize: "14px", color: "#F0EDE8", lineHeight: 1.1, fontFamily: "Sora,sans-serif" }}>NexusSchedule</div>
              <div style={{ fontFamily: "JetBrains Mono,monospace", fontSize: "9px", color: "#94A3B8", letterSpacing: "1.4px", marginTop: "2px" }}>AI TIMETABLE</div>
            </div>
          )}
        </div>
        {isMobile && (
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileOpen(false)}
            style={{ background: "transparent", border: "none", color: "#94A3B8", fontSize: "16px", cursor: "pointer", padding: "4px" }}
          >✕</button>
        )}
      </div>

      {/* Nav links */}
      <nav aria-label="Main navigation" style={{ flex: 1, padding: "6px 10px", overflowY: "auto", overflowX: "hidden" }}>
        {NAV_ITEMS.map(item => {
          if (item.access === "admin" && !isAdmin) return null;
          if (item.access === "editor" && !["admin", "coordinator"].includes(role)) return null;
          if (item.access === "faculty" && !canSeeMyTimetable) return null;

          const active = location.pathname === item.path;
          return (
            <button
              key={item.path}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => { navigate(item.path); if (isMobile) setMobileOpen(false); }}
              title={effectiveCollapsed ? item.label : undefined}
              style={{
                width: "100%",
                display: "flex", alignItems: "center", gap: "10px",
                padding: effectiveCollapsed ? "10px" : "9px 12px",
                justifyContent: effectiveCollapsed ? "center" : "flex-start",
                borderRadius: "8px", cursor: "pointer",
                marginBottom: "2px",
                border: "none",
                background: active ? "rgba(234,179,8,0.12)" : "transparent",
                color: active ? "#EAB308" : "#94A3B8",
                borderLeft: active && !effectiveCollapsed ? "2px solid #EAB308" : "2px solid transparent",
                transition: "all 0.15s",
                fontFamily: "Sora,sans-serif",
                textAlign: "left",
              }}
              onMouseEnter={e => { if (!active) e.currentTarget.style.background = "rgba(255,255,255,0.05)"; }}
              onMouseLeave={e => { if (!active) e.currentTarget.style.background = "transparent"; }}
            >
              <span aria-hidden="true" style={{ fontSize: "14px", flexShrink: 0 }}>{item.icon}</span>
              {!effectiveCollapsed && <span style={{ fontSize: "13px", fontWeight: active ? "600" : "400", whiteSpace: "nowrap" }}>{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Collapse toggle — hidden on mobile */}
      {!isMobile && (
      <div style={{ padding: collapsed ? "10px" : "10px 14px", borderTop: "1px solid rgba(255,255,255,0.07)" }}>
        <button
          type="button"
          onClick={() => setCollapsed(c => !c)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          style={{
            width: "100%",
            padding: "7px",
            borderRadius: "7px",
            background: "rgba(255,255,255,0.04)",
            border: "1px solid rgba(255,255,255,0.08)",
            color: "#94A3B8",
            cursor: "pointer",
            fontSize: "12px",
            display: "flex", alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            fontFamily: "Sora,sans-serif",
            transition: "all 0.15s",
          }}
          onMouseEnter={e => { e.currentTarget.style.color = "#EAB308"; e.currentTarget.style.borderColor = "rgba(234,179,8,0.3)"; }}
          onMouseLeave={e => { e.currentTarget.style.color = "#94A3B8"; e.currentTarget.style.borderColor = "rgba(255,255,255,0.08)"; }}
        >
          <span aria-hidden="true" style={{ display: "inline-block", transform: collapsed ? "rotate(180deg)" : "none", transition: "transform 0.2s" }}>◀</span>
          {!collapsed && <span>Collapse</span>}
        </button>
      </div>
      )}
    </aside>
    </>
  );
}

export { EXPANDED_WIDTH, COLLAPSED_WIDTH };