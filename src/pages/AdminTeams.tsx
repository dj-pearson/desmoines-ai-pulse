import AdminNav from "@/components/admin/AdminNav";
import { TeamManager } from "@/components/admin/TeamManager";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";

export default function AdminTeams() {
  useDocumentTitle("Teams · Admin");
  return (
    <div className="min-h-screen bg-background">
      <AdminNav />
      <div className="p-4 md:p-6">
        <TeamManager />
      </div>
    </div>
  );
}
