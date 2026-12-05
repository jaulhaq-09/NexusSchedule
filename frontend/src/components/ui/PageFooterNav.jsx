import { useNavigate } from "react-router-dom";

export default function PageFooterNav({ prevTo, prevLabel, nextTo, nextLabel, padding = "24px 0 8px" }) {
  const navigate = useNavigate();

  return (
    <div
      className="no-print"
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding,
        gap: "16px",
      }}
    >
      {prevTo ? (
        <button
          type="button"
          onClick={() => navigate(prevTo)}
          title={prevLabel ? `Previous: ${prevLabel}` : "Previous page"}
          aria-label={prevLabel ? `Previous: ${prevLabel}` : "Previous page"}
          style={{
            width: "38px",
            height: "38px",
            backgroundColor: "rgba(148,163,184,0.12)",
            color: "#CBD5E1",
            border: "1px solid rgba(148,163,184,0.28)",
            borderRadius: "8px",
            fontSize: "16px",
            fontWeight: "600",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transition: "all 0.2s",
          }}
        >
          ←
        </button>
      ) : <span />}

      {nextTo ? (
        <button
          type="button"
          onClick={() => navigate(nextTo)}
          title={nextLabel ? `Next: ${nextLabel}` : "Next page"}
          aria-label={nextLabel ? `Next: ${nextLabel}` : "Next page"}
          style={{
            width: "38px",
            height: "38px",
            backgroundColor: "#EAB308",
            color: "#0A0C12",
            border: "none",
            borderRadius: "8px",
            fontSize: "16px",
            fontWeight: "700",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transition: "all 0.2s",
          }}
        >
          →
        </button>
      ) : <span />}
    </div>
  );
}
