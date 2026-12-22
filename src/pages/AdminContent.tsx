import { useState, useEffect, useCallback } from "react";
import { createLogger } from '@/lib/logger';
import { useAdminAuth } from "@/hooks/useAdminAuth";
import { useTabState } from "@/hooks/useTabState";

const log = createLogger('AdminContent');
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import AdminNav from "@/components/admin/AdminNav";
import ContentEditDialog from "@/components/ContentEditDialog";
import ContentTemplateSelector from "@/components/ContentTemplateSelector";
import ContentTable from "@/components/ContentTable";
import ArticlesManager from "@/components/ArticlesManager";
import VenuesManager from "@/components/admin/VenuesManager";
import MergeReviewPanel from "@/components/admin/MergeReviewPanel";
import ModerationQueuePanel from "@/components/admin/ModerationQueuePanel";
import GooglePlacesRestaurantTools from "@/components/GooglePlacesRestaurantTools";
import { BookingLinkWorklist } from "@/components/admin/BookingLinkWorklist";
import { AdminRestaurantRecords } from "@/components/admin/AdminRestaurantRecords";
import { hideRestaurant } from "@/lib/restaurantAdmin";
import GooglePlacesHotelTools from "@/components/GooglePlacesHotelTools";
import { RestaurantBulkUpdaterSimple } from "@/components/RestaurantBulkUpdaterSimple";
import CatchDesmoinUrlExtractor from "@/components/CatchDesmoinUrlExtractor";
import FixBrokenEventUrls from "@/components/FixBrokenEventUrls";
import { DomainHighlightManager } from "@/components/DomainHighlightManager";
import { Button } from "@/components/ui/button";
import {
  Calendar,
  Utensils,
  Building,
  Building2,
  Camera,
  Play,
  MapPin,
  FileText,
  Plus,
  GitMerge,
  ShieldAlert,
} from "lucide-react";
import { useEvents } from "@/hooks/useEvents";
import { useRestaurants } from "@/hooks/useRestaurants";
import { useAttractions } from "@/hooks/useAttractions";
import { usePlaygrounds } from "@/hooks/usePlaygrounds";
import { useRestaurantOpeningsAdmin } from "@/hooks/useRestaurantOpenings";
import { useHotels } from "@/hooks/useHotels";
import { ContentItem, ContentType } from "@/lib/types";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast";
import { handleError } from "@/lib/errorHandler";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";

const CONTENT_TABS = [
  { id: "events", label: "Events", icon: Calendar },
  { id: "restaurants", label: "Restaurants", icon: Utensils },
  { id: "restaurant-openings", label: "Restaurant Openings", icon: Building },
  { id: "hotels", label: "Hotels", icon: Building2 },
  { id: "attractions", label: "Attractions", icon: Camera },
  { id: "playgrounds", label: "Playgrounds", icon: Play },
  { id: "venues", label: "Known Venues", icon: MapPin },
  { id: "duplicates", label: "Duplicates", icon: GitMerge },
  { id: "moderation", label: "Moderation", icon: ShieldAlert },
  { id: "articles", label: "Articles", icon: FileText },
  { id: "article-editor", label: "New Article", icon: Plus },
];

const CONTENT_TAB_IDS = CONTENT_TABS.map((tab) => tab.id);

export default function AdminContent() {
  const { userRole } = useAdminAuth();
  useDocumentTitle("Content Management");
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useTabState("events", { validTabs: CONTENT_TAB_IDS });
  const [brokenLinksOnly, setBrokenLinksOnly] = useState(false);
  // WEB-FEAT-103: the records table (automation fields, drawer, hide) or the
  // content table (SEO, writeups, images) on the Restaurants tab.
  const [restaurantView, setRestaurantView] = useState<"records" | "bookings" | "content">("records");

  // Search state for each content type
  const [searchTerms, setSearchTerms] = useState({
    events: "",
    restaurants: "",
    attractions: "",
    playgrounds: "",
    restaurantOpenings: "",
    hotels: "",
  });

  const [inputValues, setInputValues] = useState({
    events: "",
    restaurants: "",
    attractions: "",
    playgrounds: "",
    restaurantOpenings: "",
    hotels: "",
  });

  // Debounce the search term updates
  useEffect(() => {
    const timeouts = {
      events: setTimeout(
        () => setSearchTerms((prev) => ({ ...prev, events: inputValues.events })),
        300
      ),
      restaurants: setTimeout(
        () => setSearchTerms((prev) => ({ ...prev, restaurants: inputValues.restaurants })),
        300
      ),
      attractions: setTimeout(
        () => setSearchTerms((prev) => ({ ...prev, attractions: inputValues.attractions })),
        300
      ),
      playgrounds: setTimeout(
        () => setSearchTerms((prev) => ({ ...prev, playgrounds: inputValues.playgrounds })),
        300
      ),
      restaurantOpenings: setTimeout(
        () => setSearchTerms((prev) => ({ ...prev, restaurantOpenings: inputValues.restaurantOpenings })),
        300
      ),
      hotels: setTimeout(
        () => setSearchTerms((prev) => ({ ...prev, hotels: inputValues.hotels })),
        300
      ),
    };

    return () => {
      Object.values(timeouts).forEach((timeout) => clearTimeout(timeout));
    };
  }, [inputValues]);

  const handleEventsSearch = useCallback((search: string) => {
    setInputValues((prev) => ({ ...prev, events: search }));
  }, []);

  const handleRestaurantsSearch = useCallback((search: string) => {
    setInputValues((prev) => ({ ...prev, restaurants: search }));
  }, []);

  const handleAttractionsSearch = useCallback((search: string) => {
    setInputValues((prev) => ({ ...prev, attractions: search }));
  }, []);

  const handlePlaygroundsSearch = useCallback((search: string) => {
    setInputValues((prev) => ({ ...prev, playgrounds: search }));
  }, []);

  const handleRestaurantOpeningsSearch = useCallback((search: string) => {
    setInputValues((prev) => ({ ...prev, restaurantOpenings: search }));
  }, []);

  const handleHotelsSearch = useCallback((search: string) => {
    setInputValues((prev) => ({ ...prev, hotels: search }));
  }, []);

  // Edit dialog state
  const [editDialog, setEditDialog] = useState<{
    open: boolean;
    contentType: ContentType | null;
    item: ContentItem | null;
  }>({
    open: false,
    contentType: null,
    item: null,
  });

  // Template selector state
  const [templateSelector, setTemplateSelector] = useState<{
    open: boolean;
    contentType: 'event' | 'article' | null;
  }>({
    open: false,
    contentType: null,
  });

  // Data hooks with search filters
  // includeAdminFields: ContentTable shows a "has a writeup" tick, and
  // ai_writeup left the public list projections because it is ~2 KB of prose
  // per row that no card renders (WEB-PERF-035).
  const events = useEvents({ search: searchTerms.events, includeAdminFields: true });
  const restaurants = useRestaurants({ search: searchTerms.restaurants, includeAdminFields: true });
  // countMode: "exact" - these three feed ContentTable's "N total" and its
  // page maths, which is the one place the number is load-bearing
  // (WEB-PERF-033).
  const attractions = useAttractions({ search: searchTerms.attractions, countMode: "exact" });
  const playgrounds = usePlaygrounds({ search: searchTerms.playgrounds, countMode: "exact" });
  const restaurantOpenings = useRestaurantOpeningsAdmin({
    search: searchTerms.restaurantOpenings,
  });
  const hotels = useHotels({ search: searchTerms.hotels, activeOnly: false, countMode: "exact" });

  const canManageContent = () =>
    ["moderator", "admin", "root_admin"].includes(userRole);

  const handleEdit = (contentType: ContentType, item: ContentItem) => {
    setEditDialog({ open: true, contentType, item });
  };

  const handleCreate = (contentType: ContentType, overrides: Partial<ContentItem> = {}) => {
    if (contentType === "event") {
      setTemplateSelector({ open: true, contentType: 'event' });
      return;
    }

    let emptyItem: Partial<ContentItem> = {};

    if (contentType === "restaurant") {
      emptyItem = {
        name: "",
        description: "",
        location: "",
        cuisine: "",
        price_range: "$$",
        phone: "",
        website: "",
        rating: null,
        image_url: "",
        status: "open",
        opening_date: null,
        opening_timeframe: "",
        is_featured: false,
      };
    } else if (contentType === "attraction") {
      emptyItem = {
        name: "",
        description: "",
        location: "",
        type: "",
        website: "",
        image_url: "",
        rating: null,
        is_featured: false,
      };
    } else if (contentType === "playground") {
      emptyItem = {
        name: "",
        description: "",
        location: "",
        age_range: "",
        amenities: [],
        image_url: "",
        rating: null,
        is_featured: false,
      };
    } else if (contentType === "hotel") {
      emptyItem = {
        name: "",
        slug: "",
        description: "",
        short_description: "",
        address: "",
        city: "Des Moines",
        state: "IA",
        area: "Downtown",
        phone: "",
        website: "",
        affiliate_url: "",
        image_url: "",
        hotel_type: "Hotel",
        chain_name: "",
        brand_parent: "",
        price_range: "$$",
        amenities: [],
        is_featured: false,
        is_active: true,
      } as any;
    }

    setEditDialog({
      open: true,
      contentType,
      item: { ...emptyItem, ...overrides, isNew: true } as unknown as ContentItem,
    });
  };

  const handleTemplateSelect = (template: any) => {
    const contentType = templateSelector.contentType;
    if (!contentType) return;

    setTemplateSelector({ open: false, contentType: null });

    let emptyItem: Partial<ContentItem> = {};

    if (contentType === 'event') {
      emptyItem = {
        title: "",
        original_description: "",
        date: new Date(),
        location: "",
        venue: "",
        category: "General",
        price: "",
        source_url: "",
        is_featured: false,
        is_enhanced: false,
      };

      if (template) {
        emptyItem = { ...emptyItem, ...template.defaultValues };
      }
    }

    setEditDialog({
      open: true,
      contentType: contentType as ContentType,
      item: { ...emptyItem, isNew: true } as unknown as ContentItem,
    });
  };

  const handleDelete = async (contentType: string, id: string) => {
    // WEB-FEAT-103: a restaurant is hidden, never deleted. The row stays, its
    // page says the listing was removed, and its name and place id go on the
    // do-not-ingest list (hide_restaurant).
    if (contentType === "restaurant") {
      try {
        await hideRestaurant(id, "");
        toast.success("Restaurant hidden. Unhide it from its record on the Restaurants tab.");
        restaurants.refetch();
        restaurantOpenings.refetch();
        void queryClient.invalidateQueries({ queryKey: ["admin-restaurant-records"] });
      } catch (error) {
        handleError(error, { component: "AdminContent", action: "hideRestaurant" });
        toast.error("Failed to hide: " + (error as Error).message);
      }
      return;
    }
    try {
      const tableNameMap: Record<
        string,
        "events" | "attractions" | "playgrounds" | "hotels"
      > = {
        event: "events",
        attraction: "attractions",
        playground: "playgrounds",
        hotel: "hotels",
      };

      const tableName = tableNameMap[contentType];
      if (!tableName) throw new Error(`Unknown content type: ${contentType}`);

      const { error } = await supabase.from(tableName).delete().eq("id", id);
      if (error) throw error;

      toast.success(
        `${contentType.charAt(0).toUpperCase() + contentType.slice(1)} deleted successfully!`
      );

      if (contentType === "event") events.refetch();
      else if (contentType === "attraction") attractions.refetch();
      else if (contentType === "playground") playgrounds.refetch();
      else if (contentType === "hotel") hotels.refetch();
    } catch (error) {
      log.error('handleDelete', 'Delete error', { error });
      toast.error("Failed to delete: " + (error as Error).message);
    }
  };

  const handleSave = async () => {
    const { contentType } = editDialog;
    try {
      if (contentType === "event") {
        await events.refetch();
        // WEB-PERF-032: was the bare ["events"], which also took out the
        // homepage's featured rail on every field edit. The edit dialog cannot
        // change is_featured or is_sponsored, so lists and details are the
        // whole of what this write can affect.
        await queryClient.invalidateQueries({ queryKey: queryKeys.events.lists() });
        await queryClient.invalidateQueries({ queryKey: queryKeys.events.details() });
      } else if (contentType === "restaurant") {
        await restaurants.refetch();
        await queryClient.invalidateQueries({ queryKey: ["restaurants"] });
        await restaurantOpenings.refetch();
        await queryClient.invalidateQueries({});
      } else if (contentType === "attraction") {
        await attractions.refetch();
        await queryClient.invalidateQueries({ queryKey: ["attractions"] });
      } else if (contentType === "playground") {
        await playgrounds.refetch();
        await queryClient.invalidateQueries({ queryKey: ["playgrounds"] });
      } else if (contentType === "hotel") {
        await hotels.refetch();
        await queryClient.invalidateQueries({ queryKey: ["hotels"] });
      }
    } catch (error) {
      log.error('handleSave', 'Error during save', { error });
    }
  };

  if (!canManageContent()) {
    return (
      <div className="min-h-screen bg-background">
        <AdminNav />
        <div className="p-6 text-center text-muted-foreground">
          You do not have permission to manage content.
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="min-h-screen bg-background">
        <AdminNav />
        <div className="p-4 md:p-6">
          {/* Tab Navigation */}
          <div className="mb-6 overflow-x-auto">
            <div className="flex items-center gap-1 min-w-max">
              {CONTENT_TABS.map((tab) => {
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
          {activeTab === "events" && (
            <div className="space-y-6">
              <CatchDesmoinUrlExtractor />
              <FixBrokenEventUrls />
              <DomainHighlightManager />
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={brokenLinksOnly}
                  onChange={(e) => setBrokenLinksOnly(e.target.checked)}
                />
                Show only events with broken source links (WEB-AUTO-004)
              </label>
              <ContentTable
                type="event"
                items={
                  brokenLinksOnly
                    ? events.events.filter(
                        (e) => (e as { source_url_broken?: boolean }).source_url_broken,
                      )
                    : events.events
                }
                isLoading={events.isLoading}
                totalCount={events.events.length}
                searchValue={inputValues.events}
                onEdit={(item) => handleEdit("event", item)}
                onDelete={(id) => handleDelete("event", id)}
                onSearch={handleEventsSearch}
                onFilter={(filter) => log.debug('filter', 'Filter events', { filter })}
                onCreate={() => handleCreate("event")}
                onRefresh={events.refetch}
              />
            </div>
          )}

          {activeTab === "restaurants" && (
            <div className="space-y-6">
              <GooglePlacesRestaurantTools />
              <RestaurantBulkUpdaterSimple />
              <div className="flex gap-2" role="group" aria-label="Restaurant view">
                {(["records", "bookings", "content"] as const).map((v) => (
                  <Button
                    key={v}
                    type="button"
                    variant={restaurantView === v ? "default" : "outline"}
                    aria-pressed={restaurantView === v}
                    className="min-h-11"
                    onClick={() => setRestaurantView(v)}
                  >
                    {{ records: "Records", bookings: "Booking links", content: "Content tools" }[v]}
                  </Button>
                ))}
              </div>
              {restaurantView === "bookings" ? (
                <BookingLinkWorklist />
              ) : restaurantView === "records" ? (
                <AdminRestaurantRecords
                  onEditContent={(row) => handleEdit("restaurant", row as unknown as ContentItem)}
                />
              ) : (
                <ContentTable
                  type="restaurant"
                  items={restaurants.restaurants}
                  isLoading={restaurants.isLoading}
                  totalCount={restaurants.restaurants.length}
                  searchValue={inputValues.restaurants}
                  onEdit={(item) => handleEdit("restaurant", item)}
                  onDelete={(id) => handleDelete("restaurant", id)}
                  removeAction="hide"
                  onSearch={handleRestaurantsSearch}
                  onFilter={(filter) => log.debug('filter', 'Filter restaurants', { filter })}
                  onCreate={() => handleCreate("restaurant")}
                />
              )}
            </div>
          )}

          {activeTab === "restaurant-openings" && (
            <ContentTable
              type="restaurant"
              items={restaurants.restaurants.filter((r) => {
                const matchesSearch =
                  !searchTerms.restaurantOpenings ||
                  r.name
                    ?.toLowerCase()
                    .includes(searchTerms.restaurantOpenings.toLowerCase()) ||
                  r.cuisine
                    ?.toLowerCase()
                    .includes(searchTerms.restaurantOpenings.toLowerCase()) ||
                  r.location
                    ?.toLowerCase()
                    .includes(searchTerms.restaurantOpenings.toLowerCase());

                const isOpening =
                  r.status === "opening_soon" ||
                  r.status === "newly_opened" ||
                  r.status === "announced" ||
                  r.opening_date ||
                  r.opening_timeframe;

                return matchesSearch && isOpening;
              })}
              isLoading={restaurants.isLoading}
              totalCount={
                restaurants.restaurants.filter((r) => {
                  const matchesSearch =
                    !searchTerms.restaurantOpenings ||
                    r.name
                      ?.toLowerCase()
                      .includes(searchTerms.restaurantOpenings.toLowerCase()) ||
                    r.cuisine
                      ?.toLowerCase()
                      .includes(searchTerms.restaurantOpenings.toLowerCase()) ||
                    r.location
                      ?.toLowerCase()
                      .includes(searchTerms.restaurantOpenings.toLowerCase());

                  const isOpening =
                    r.status === "opening_soon" ||
                    r.status === "newly_opened" ||
                    r.status === "announced" ||
                    r.opening_date ||
                    r.opening_timeframe;

                  return matchesSearch && isOpening;
                }).length
              }
              searchValue={inputValues.restaurantOpenings}
              onEdit={(item) => handleEdit("restaurant", item)}
              onDelete={(id) => handleDelete("restaurant", id)}
              removeAction="hide"
              onSearch={handleRestaurantOpeningsSearch}
              onFilter={(filter) => log.debug('filter', 'Filter restaurant openings', { filter })}
              // WEB-FEAT-103: this button logged and did nothing. It now opens
              // the same editor as Restaurants, starting as announced.
              onCreate={() => handleCreate("restaurant", { status: "announced" } as Partial<ContentItem>)}
            />
          )}

          {activeTab === "hotels" && (
            <div className="space-y-6">
              <GooglePlacesHotelTools />
              <ContentTable
                type="hotel"
                items={hotels.hotels}
                isLoading={hotels.isLoading}
                totalCount={hotels.hotels.length}
                searchValue={inputValues.hotels}
                onEdit={(item) => handleEdit("hotel", item)}
                onDelete={(id) => handleDelete("hotel", id)}
                onSearch={handleHotelsSearch}
                onFilter={(filter) => log.debug('filter', 'Filter hotels', { filter })}
                onCreate={() => handleCreate("hotel")}
              />
            </div>
          )}

          {activeTab === "attractions" && (
            <ContentTable
              type="attraction"
              items={attractions.attractions}
              isLoading={attractions.isLoading}
              totalCount={attractions.attractions.length}
              searchValue={inputValues.attractions}
              onEdit={(item) => handleEdit("attraction", item)}
              onDelete={(id) => handleDelete("attraction", id)}
              onSearch={handleAttractionsSearch}
              onFilter={(filter) => log.debug('filter', 'Filter attractions', { filter })}
              onCreate={() => handleCreate("attraction")}
            />
          )}

          {activeTab === "playgrounds" && (
            <ContentTable
              type="playground"
              items={playgrounds.playgrounds}
              isLoading={playgrounds.isLoading}
              totalCount={playgrounds.playgrounds.length}
              searchValue={inputValues.playgrounds}
              onEdit={(item) => handleEdit("playground", item)}
              onDelete={(id) => handleDelete("playground", id)}
              onSearch={handlePlaygroundsSearch}
              onFilter={(filter) => log.debug('filter', 'Filter playgrounds', { filter })}
              onCreate={() => handleCreate("playground")}
            />
          )}

          {activeTab === "venues" && <VenuesManager />}

          {activeTab === "duplicates" && <MergeReviewPanel />}

          {activeTab === "moderation" && <ModerationQueuePanel />}

          {activeTab === "articles" && <ArticlesManager />}

          {activeTab === "article-editor" && (
            <div className="p-6">
              <iframe
                src="/admin/articles/new"
                className="w-full h-[800px] border rounded-lg"
                title="Article Editor"
              />
            </div>
          )}
        </div>
      </div>

      {/* Content Template Selector */}
      {templateSelector.open && templateSelector.contentType && (
        <ContentTemplateSelector
          open={templateSelector.open}
          onOpenChange={(open) => {
            if (!open) {
              setTemplateSelector({ open: false, contentType: null });
            }
          }}
          contentType={templateSelector.contentType}
          onSelectTemplate={handleTemplateSelect}
        />
      )}

      {/* Content Edit Dialog */}
      {editDialog.open && editDialog.contentType && editDialog.item && (
        <ContentEditDialog
          open={editDialog.open}
          onOpenChange={(open) => setEditDialog((prev) => ({ ...prev, open }))}
          contentType={editDialog.contentType}
          item={editDialog.item}
          onSave={handleSave}
        />
      )}
    </>
  );
}
