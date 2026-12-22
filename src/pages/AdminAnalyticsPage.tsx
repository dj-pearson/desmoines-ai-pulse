import { useAdminAuth } from "@/hooks/useAdminAuth";
import { useTabState } from "@/hooks/useTabState";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { createLogger } from '@/lib/logger';

const log = createLogger('AdminAnalyticsPage');
import AdminNav from "@/components/admin/AdminNav";
import AdminAnalyticsDashboard from "@/components/AdminAnalyticsDashboard";
import { ActivityLogViewer } from "@/components/ActivityLogViewer";
import { DataQualityDashboard } from "@/components/DataQualityDashboard";
import { SearchTrafficDashboard } from "@/components/admin/SearchTrafficDashboard";
import AuditLogPanel from "@/components/admin/AuditLogPanel";
import ConversionFunnelChart from "@/components/admin/ConversionFunnelChart";
import { useEvents } from "@/hooks/useEvents";
import { useRestaurants } from "@/hooks/useRestaurants";
import { useAttractions } from "@/hooks/useAttractions";
import { usePlaygrounds } from "@/hooks/usePlaygrounds";
import UserInsightsDashboard from "@/components/admin/UserInsightsDashboard";
import { SubscriptionSourcesPanel } from "@/components/admin/SubscriptionSourcesPanel";
import { ShareAnalyticsPanel } from "@/components/admin/ShareAnalyticsPanel";
import {
  BarChart3,
  ScrollText,
  CheckCircle,
  TrendingUp,
  ClipboardList,
  Filter,
  Users,
  Share2,
} from "lucide-react";

// No "CRM Dashboard" tab: CrmDashboard reads crm_contacts, crm_deals,
// crm_tasks and crm_segments, and none of them exists (scripts/db-snapshot.json
// lists only crm_accounts, crm_activities, crm_leads and crm_opportunities), so
// every panel on it was an empty state. The advertiser pipeline that does work
// is /admin/crm. An old ?tab=crm link falls back to the first tab.
const ANALYTICS_TABS = [
  { id: "users", label: "Users", icon: Users },
  { id: "analytics", label: "Advanced Analytics", icon: BarChart3 },
  { id: "search-traffic", label: "Search Traffic", icon: TrendingUp },
  { id: "funnel", label: "Conversion Funnel", icon: Filter },
  { id: "sharing", label: "Sharing", icon: Share2 },
  { id: "activity-logs", label: "Activity Logs", icon: ScrollText },
  { id: "audit-log", label: "Audit Log", icon: ClipboardList },
  { id: "data-quality", label: "Data Quality", icon: CheckCircle },
];

const ANALYTICS_TAB_IDS = ANALYTICS_TABS.map((tab) => tab.id);

export default function AdminAnalyticsPage() {
  const { userRole } = useAdminAuth();
  useDocumentTitle("Analytics Dashboard");
  const [activeTab, setActiveTab] = useTabState("users", { validTabs: ANALYTICS_TAB_IDS });

  // Data hooks needed for DataQualityDashboard
  const events = useEvents();
  const restaurants = useRestaurants();
  const attractions = useAttractions();
  const playgrounds = usePlaygrounds();

  const canManageUsers = () => ["admin", "root_admin"].includes(userRole);

  if (!canManageUsers()) {
    return (
      <div className="min-h-screen bg-background">
        <AdminNav />
        <div className="p-6 text-center text-muted-foreground">
          You do not have permission to access analytics.
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <AdminNav />
      <div className="p-4 md:p-6">
        {/* Tab Navigation */}
        <div className="mb-6 overflow-x-auto">
          <div className="flex items-center gap-1 min-w-max">
            {ANALYTICS_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    activeTab === tab.id
                      ? "bg-primary text-primary-foreground"
                      : "hover:bg-accent hover:text-accent-foreground text-muted-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Tab Content */}
        {activeTab === "users" && <UserInsightsDashboard />}

        {activeTab === "analytics" && <AdminAnalyticsDashboard />}

        {activeTab === "search-traffic" && <SearchTrafficDashboard />}

        {activeTab === "funnel" && (
          <div className="space-y-6">
            <ConversionFunnelChart funnel="subscription" />
            <SubscriptionSourcesPanel />
            <ConversionFunnelChart funnel="advertiser" />
          </div>
        )}

        {activeTab === "sharing" && <ShareAnalyticsPanel />}

        {activeTab === "activity-logs" && <ActivityLogViewer />}

        {activeTab === "data-quality" && (
          <DataQualityDashboard
            events={events.events}
            restaurants={restaurants.restaurants}
            attractions={attractions.attractions}
            playgrounds={playgrounds.playgrounds}
            onViewItem={(contentType, itemId) => {
              // Navigate to the content page - simplified from original
              log.debug('viewItem', 'View item', { contentType, itemId });
            }}
          />
        )}

        {activeTab === "audit-log" && <AuditLogPanel />}
      </div>
    </div>
  );
}
