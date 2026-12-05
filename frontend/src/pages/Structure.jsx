import TimetableStructureDesigner from "../components/TimetableStructureDesigner";
import PageFooterNav from "../components/ui/PageFooterNav";
import { useNavigate } from "react-router-dom";

const Structure = () => {
  const navigate = useNavigate();

  return (
    <div style={{ minHeight: "100vh", background: "linear-gradient(135deg, #080C14 0%, #0F172A 100%)" }}>
      <TimetableStructureDesigner onNavigateToConfig={() => navigate("/timetable")} />
      <PageFooterNav
        prevTo="/dashboard"
        prevLabel="Dashboard"
        nextTo="/faculty"
        nextLabel="Faculty"
        padding="16px 24px 32px"
      />
    </div>
  );
};

export default Structure;
