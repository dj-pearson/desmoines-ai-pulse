import AdminNav from "@/components/admin/AdminNav";
import { MeetingVenueManager } from "@/components/admin/MeetingVenueManager";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";

export default function AdminMeetingVenues() {
  useDocumentTitle("Meeting venues · Admin");
  return (
    <div className="min-h-screen bg-background">
      <AdminNav />
      <div className="p-4 md:p-6">
        <MeetingVenueManager />
      </div>
    </div>
  );
}
