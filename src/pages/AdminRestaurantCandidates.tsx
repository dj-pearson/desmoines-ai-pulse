import AdminNav from "@/components/admin/AdminNav";
import { RestaurantCandidateQueue } from "@/components/admin/RestaurantCandidateQueue";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";

export default function AdminRestaurantCandidates() {
  useDocumentTitle("Restaurant candidates · Admin");
  return (
    <div className="min-h-screen bg-background">
      <AdminNav />
      <div className="mx-auto max-w-5xl p-4 pb-24 md:p-6 md:pb-24">
        <RestaurantCandidateQueue />
      </div>
    </div>
  );
}
