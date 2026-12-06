import AdminNav from "@/components/admin/AdminNav";
import { ItineraryManager } from "@/components/admin/ItineraryManager";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";

export default function AdminItineraries() {
  useDocumentTitle("Itineraries · Admin");
  return (
    <div className="min-h-screen bg-background">
      <AdminNav />
      <div className="p-4 md:p-6">
        <ItineraryManager />
      </div>
    </div>
  );
}
