import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Search, AlertTriangle, CheckCircle, XCircle, Loader2, Plus, RefreshCw, Info, Ban, Trash2, Eye, EyeOff } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { createLogger } from '@/lib/logger';
import { isUnknownColumnError } from "@/lib/postgrestErrors";
import { SpriteIcon } from "@/components/ui/SpriteIcon";

const log = createLogger('GooglePlacesRestaurantTools');

interface GooglePlacesResult {
  place_id: string;
  name: string;
  formatted_address: string;
  business_status: string;
  rating?: number;
  user_ratings_total?: number;
  // Places API (New) enum, e.g. "PRICE_LEVEL_MODERATE" (search-new-restaurants
  // passes place.priceLevel through as-is).
  price_level?: string;
  types: string[];
  opening_hours?: {
    open_now: boolean;
  };
  photos?: Array<{
    photo_reference: string;
    height: number;
    width: number;
  }>;
  formatted_phone_number?: string;
  website?: string;
  cuisine_type?: string;
  /** Listings sharing this name: another location, or this place without a place id. */
  same_name_listings?: Array<{ location: string | null; has_place_id: boolean }>;
}

interface RestaurantStatus {
  id: string;
  name: string;
  current_status: string;
  google_status: string;
  needs_update: boolean;
}

interface BlacklistEntry {
  id: string;
  google_place_id: string | null;
  restaurant_name: string;
  reason: string;
  reason_category: string;
  formatted_address: string | null;
  blocked_at: string;
}

type BlacklistCategory =
  | "not_restaurant"
  | "chain"
  | "duplicate"
  | "out_of_scope"
  | "closed_permanent"
  | "spam"
  | "added_to_db"
  | "other";

const BLACKLIST_CATEGORIES: { value: BlacklistCategory; label: string }[] = [
  { value: "not_restaurant", label: "Not a Restaurant" },
  { value: "chain", label: "Chain/Fast Food" },
  { value: "duplicate", label: "Duplicate Entry" },
  { value: "out_of_scope", label: "Out of Area" },
  { value: "closed_permanent", label: "Permanently Closed" },
  { value: "spam", label: "Spam/Fake" },
  { value: "added_to_db", label: "Already Added" },
  { value: "other", label: "Other" },
];

// BEGIN pure: placesPriceRange
// Self-contained: supabase/functions/_tests/restaurant-ingest-honesty.test.ts
// lifts this block out and runs it.
const PLACES_PRICE_RANGE: Record<string, string> = {
  PRICE_LEVEL_INEXPENSIVE: "$",
  PRICE_LEVEL_MODERATE: "$$",
  PRICE_LEVEL_EXPENSIVE: "$$$",
  PRICE_LEVEL_VERY_EXPENSIVE: "$$$$",
};

/**
 * Google's price level as the dollar signs the site shows, or null when
 * Google gave none (or FREE / UNSPECIFIED). `Array(level).fill("$")` on the
 * enum string produced "$" for every place, and a missing level became "$$".
 */
function placesPriceRange(level: string | null | undefined): string | null {
  if (!level) return null;
  return PLACES_PRICE_RANGE[level] ?? null;
}
// END pure: placesPriceRange

// check-restaurant-status refuses more than this many ids per call.
const STATUS_CHECK_BATCH = 50;

export default function GooglePlacesRestaurantTools() {
  const [searchLocation, setSearchLocation] = useState("Des Moines, IA");
  const [searchRadius, setSearchRadius] = useState("5000");
  const adding = useRef(new Set<string>());
  const [newRestaurants, setNewRestaurants] = useState<GooglePlacesResult[]>(
    []
  );
  const [closedRestaurants, setClosedRestaurants] = useState<
    RestaurantStatus[]
  >([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isCheckingClosed, setIsCheckingClosed] = useState(false);
  const [hasCheckedStatus, setHasCheckedStatus] = useState(false);
  const [searchResults, setSearchResults] = useState<string>("");
  const [searchOffset, setSearchOffset] = useState(0);
  const [hasMoreResults, setHasMoreResults] = useState(false);
  const { toast } = useToast();

  // Blacklist state
  const [blacklist, setBlacklist] = useState<BlacklistEntry[]>([]);
  const [isLoadingBlacklist, setIsLoadingBlacklist] = useState(false);
  const [showBlacklist, setShowBlacklist] = useState(false);
  const [blacklistDialogOpen, setBlacklistDialogOpen] = useState(false);
  const [selectedForBlacklist, setSelectedForBlacklist] =
    useState<GooglePlacesResult | null>(null);
  const [blacklistReason, setBlacklistReason] = useState("");
  const [blacklistCategory, setBlacklistCategory] =
    useState<BlacklistCategory>("not_restaurant");

  // Load blacklist entries
  const loadBlacklist = async () => {
    setIsLoadingBlacklist(true);
    try {
      const { data, error } = await supabase
        .from("restaurant_blacklist")
        .select("*")
        .order("blocked_at", { ascending: false });

      if (error) throw error;
      setBlacklist(data || []);
    } catch (error) {
      log.error('loadBlacklist', 'Error loading blacklist', { data: error });
      toast({
        title: "Error",
        description: "Failed to load blacklist",
        variant: "destructive",
      });
    } finally {
      setIsLoadingBlacklist(false);
    }
  };

  // Add to blacklist
  const addToBlacklist = async () => {
    if (!selectedForBlacklist || !blacklistReason.trim()) {
      toast({
        title: "Error",
        description: "Please provide a reason for blacklisting",
        variant: "destructive",
      });
      return;
    }

    try {
      const { error } = await supabase.from("restaurant_blacklist").insert({
        google_place_id: selectedForBlacklist.place_id,
        restaurant_name: selectedForBlacklist.name,
        reason: blacklistReason,
        reason_category: blacklistCategory,
        formatted_address: selectedForBlacklist.formatted_address,
      });

      if (error) throw error;

      toast({
        title: "Added to Blacklist",
        description: `${selectedForBlacklist.name} will no longer appear in search results`,
      });

      // Remove from search results
      setNewRestaurants((prev) =>
        prev.filter((r) => r.place_id !== selectedForBlacklist.place_id)
      );

      // Reset dialog state
      setBlacklistDialogOpen(false);
      setSelectedForBlacklist(null);
      setBlacklistReason("");
      setBlacklistCategory("not_restaurant");

      // Refresh blacklist if visible
      if (showBlacklist) {
        loadBlacklist();
      }
    } catch (error) {
      log.error('addToBlacklist', 'Error adding to blacklist', { data: error });
      toast({
        title: "Error",
        description: "Failed to add to blacklist",
        variant: "destructive",
      });
    }
  };

  // Remove from blacklist
  const removeFromBlacklist = async (entry: BlacklistEntry) => {
    try {
      const { error } = await supabase
        .from("restaurant_blacklist")
        .delete()
        .eq("id", entry.id);

      if (error) throw error;

      toast({
        title: "Removed from Blacklist",
        description: `${entry.restaurant_name} can now appear in search results`,
      });

      setBlacklist((prev) => prev.filter((b) => b.id !== entry.id));
    } catch (error) {
      log.error('removeFromBlacklist', 'Error removing from blacklist', { data: error });
      toast({
        title: "Error",
        description: "Failed to remove from blacklist",
        variant: "destructive",
      });
    }
  };

  // Open blacklist dialog for a restaurant
  const openBlacklistDialog = (restaurant: GooglePlacesResult) => {
    setSelectedForBlacklist(restaurant);
    setBlacklistDialogOpen(true);
  };

  const searchNewRestaurants = async (append = false) => {
    if (!searchLocation.trim()) {
      toast({
        title: "Error",
        description: "Please enter a search location",
        variant: "destructive",
      });
      return;
    }

    setIsSearching(true);
    if (!append) {
      setSearchResults("");
      setSearchOffset(0);
      setNewRestaurants([]);
    }

    const currentOffset = append ? searchOffset : 0;

    try {
      // Call Supabase Edge Function for Google Places search
      const { data, error } = await supabase.functions.invoke(
        "search-new-restaurants",
        {
          body: {
            location: searchLocation,
            radius: parseInt(searchRadius),
            offset: currentOffset,
          },
        }
      );

      if (error) throw error;

      if (data?.restaurants) {
        if (append) {
          setNewRestaurants((prev) => [...prev, ...data.restaurants]);
        } else {
          setNewRestaurants(data.restaurants);
        }

        setHasMoreResults(data.has_more || false);
        setSearchOffset(currentOffset + 20);

        const resultMessage = `Found ${data.restaurants.length} new restaurants (${data.total_places_searched} total searched, ${data.existing_restaurants_count} already in database)`;
        setSearchResults(resultMessage);

        toast({
          title: append ? "More Results Loaded" : "Search Complete",
          description: resultMessage,
        });
      } else {
        setSearchResults("No new restaurants found");
        toast({
          title: "Search Complete",
          description: "No new restaurants found in the area",
        });
      }
    } catch (error) {
      log.error('search', 'Error searching restaurants', { data: error });
      setSearchResults("Error occurred during search");
      toast({
        title: "Search Failed",
        description:
          "Failed to search for new restaurants. Make sure Edge Functions are deployed.",
        variant: "destructive",
      });
    } finally {
      setIsSearching(false);
    }
  };

  const checkClosedRestaurants = async () => {
    setIsCheckingClosed(true);

    try {
      // Only rows Google can answer for, and rows with no status yet (a bare
      // .neq("status", "closed") drops NULLs).
      const { data: restaurants, error: fetchError } = await supabase
        .from("restaurants")
        .select("id, name, google_place_id, status")
        .not("google_place_id", "is", null)
        .or("status.is.null,status.neq.closed");

      if (fetchError) throw fetchError;

      const rows = restaurants || [];
      const flagged: RestaurantStatus[] = [];
      for (let i = 0; i < rows.length; i += STATUS_CHECK_BATCH) {
        const { data: batch, error } = await supabase.functions.invoke(
          "check-restaurant-status",
          { body: { restaurants: rows.slice(i, i + STATUS_CHECK_BATCH) } }
        );
        if (error) throw error;
        flagged.push(...((batch?.closedRestaurants as RestaurantStatus[]) ?? []));
      }
      const data = { closedRestaurants: flagged };
      setHasCheckedStatus(true);

      if (data?.closedRestaurants) {
        setClosedRestaurants(data.closedRestaurants);
        toast({
          title: "Status Check Complete",
          description: `Found ${data.closedRestaurants.length} restaurants that may be closed`,
        });
      } else {
        setClosedRestaurants([]);
        toast({
          title: "Status Check Complete",
          description: "All restaurants appear to be open",
        });
      }
    } catch (error) {
      log.error('checkStatus', 'Error checking restaurant status', { data: error });
      toast({
        title: "Status Check Failed",
        description:
          "Failed to check restaurant status. Make sure Edge Functions are deployed.",
        variant: "destructive",
      });
    } finally {
      setIsCheckingClosed(false);
    }
  };

  const addRestaurant = async (restaurant: GooglePlacesResult) => {
    // WEB-BE-088: a second click, or a result list older than the listing,
    // published the same place twice. google_place_id has no unique index yet.
    if (adding.current.has(restaurant.place_id)) return;
    adding.current.add(restaurant.place_id);
    try {
      const { data: stored, error: storedError } = await supabase
        .from("restaurants")
        .select("name")
        .eq("google_place_id", restaurant.place_id)
        .limit(1);
      if (storedError) throw storedError;
      if (stored.length > 0) {
        toast({
          title: "Already in the database",
          description: `${restaurant.formatted_address} is stored as ${stored[0].name}. Nothing was added.`,
        });
        setNewRestaurants((prev) => prev.filter((r) => r.place_id !== restaurant.place_id));
        return;
      }

      // Only what Google said. A missing cuisine or price stays null so the
      // site shows nothing rather than "American" and "$$" it made up, and
      // the description is left for a writer, not filled with provenance text.
      const row = {
        name: restaurant.name,
        location: restaurant.formatted_address,
        phone: restaurant.formatted_phone_number,
        website: restaurant.website,
        rating: restaurant.rating,
        price_range: placesPriceRange(restaurant.price_level),
        google_place_id: restaurant.place_id,
        cuisine: restaurant.cuisine_type || null,
        status: "open",
        description: null,
        is_featured: false,
      };
      // WEB-BE-070: the review count search-new-restaurants returns, the
      // date it was read, and that Google supplied the price. Migration
      // 20261121000130 adds these; before it lands the insert is retried
      // without them rather than failing the add.
      const checkedAt = new Date().toISOString();
      const priceRange = row.price_range;
      const googleFacts = {
        google_review_count: Number.isInteger(restaurant.user_ratings_total) ? restaurant.user_ratings_total : null,
        google_rating_checked_at:
          restaurant.rating != null || restaurant.user_ratings_total != null ? checkedAt : null,
        price_range_source: priceRange ? "google" : null,
        price_range_source_at: priceRange ? checkedAt : null,
      };
      let { error } = await supabase.from("restaurants").insert({ ...row, ...googleFacts } as never);
      if (error && isUnknownColumnError(error)) {
        ({ error } = await supabase.from("restaurants").insert(row));
      }

      if (error) throw error;

      toast({
        title: "Restaurant Added",
        description: `${restaurant.name} has been added to the database`,
      });

      // Remove from new restaurants list
      setNewRestaurants((prev) =>
        prev.filter((r) => r.place_id !== restaurant.place_id)
      );
    } catch (error) {
      log.error('addRestaurant', 'Error adding restaurant', { data: error });
      toast({
        title: "Failed to Add Restaurant",
        description: "Could not add restaurant to database",
        variant: "destructive",
      });
    } finally {
      adding.current.delete(restaurant.place_id);
    }
  };

  // WEB-BE-065: status is the lifecycle answer. The trigger in migration
  // 20261121000020 also closes status whenever business_status becomes
  // CLOSED_PERMANENTLY, and records this click as 'person:<uid>' in
  // status_changed_by. A person's reopen is not undone by a refresh that
  // repeats the same Google answer; see the rule in that migration.
  const markAsClosed = async (restaurantStatus: RestaurantStatus) => {
    if (restaurantStatus.google_status !== "CLOSED_PERMANENTLY") return;
    try {
      const { error } = await supabase
        .from("restaurants")
        .update({ status: "closed" })
        .eq("id", restaurantStatus.id);

      if (error) throw error;

      toast({
        title: "Restaurant Marked as Closed",
        description: `${restaurantStatus.name} has been marked as permanently closed`,
      });

      // Remove from closed restaurants list
      setClosedRestaurants((prev) =>
        prev.filter((r) => r.id !== restaurantStatus.id)
      );
    } catch (error) {
      log.error('markClosed', 'Error marking restaurant as closed', { data: error });
      toast({
        title: "Failed to Update Restaurant",
        description: "Could not mark restaurant as closed",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Search for New Restaurants */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Search className="h-5 w-5" />
            Find New Restaurants
          </CardTitle>
          <CardDescription>
            Search for new restaurants in Des Moines area using Google Places
            API
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="location">Search Location</Label>
              <Input
                id="location"
                value={searchLocation}
                onChange={(e) => setSearchLocation(e.target.value)}
                placeholder="Des Moines, IA"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="radius">Search Radius (meters)</Label>
              <Input
                id="radius"
                value={searchRadius}
                onChange={(e) => setSearchRadius(e.target.value)}
                placeholder="5000"
                type="number"
              />
            </div>
          </div>

          <div className="flex gap-2">
            <Button
              onClick={() => searchNewRestaurants(false)}
              disabled={isSearching}
              className="flex-1"
            >
              {isSearching ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Searching...
                </>
              ) : (
                <>
                  <Search className="h-4 w-4 mr-2" />
                  Search New Restaurants
                </>
              )}
            </Button>

            {hasMoreResults && (
              <Button
                onClick={() => searchNewRestaurants(true)}
                disabled={isSearching}
                variant="outline"
                className="flex-1"
              >
                {isSearching ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Loading...
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4 mr-2" />
                    Load More
                  </>
                )}
              </Button>
            )}
          </div>

          {searchResults && (
            <Alert>
              <AlertDescription>{searchResults}</AlertDescription>
            </Alert>
          )}

          {/* New Restaurants Results */}
          {newRestaurants.length > 0 && (
            <div className="space-y-4">
              <h4 className="font-semibold">New Restaurants Found:</h4>
              <div className="space-y-3">
                {newRestaurants.map((restaurant) => (
                  <div
                    key={restaurant.place_id}
                    className="border rounded-lg p-4 space-y-2"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <h5 className="font-medium">{restaurant.name}</h5>
                        <p className="text-sm text-muted-foreground flex items-center gap-1">
                          <SpriteIcon name="map-pin" className="h-3 w-3" />
                          {restaurant.formatted_address}
                        </p>
                        {restaurant.same_name_listings && restaurant.same_name_listings.length > 0 && (
                          <p className="text-sm">
                            Another location of a listed restaurant. Already listed at:{" "}
                            {restaurant.same_name_listings
                              .map((l) => `${l.location || "no address"}${l.has_place_id ? "" : " (no Google link, may be this place)"}`)
                              .join("; ")}
                          </p>
                        )}
                        {restaurant.rating && (
                          <p className="text-sm">
                            Rating: {restaurant.rating}/5 (
                            {restaurant.user_ratings_total} reviews)
                          </p>
                        )}
                        <div className="flex gap-1 mt-2">
                          {restaurant.types.slice(0, 3).map((type) => (
                            <Badge
                              key={type}
                              variant="outline"
                              className="text-xs"
                            >
                              {type.replace(/_/g, " ")}
                            </Badge>
                          ))}
                        </div>
                      </div>
                      <div className="flex gap-2 ml-4">
                        <Button
                          size="sm"
                          onClick={() => addRestaurant(restaurant)}
                        >
                          <Plus className="h-4 w-4 mr-1" />
                          Add
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openBlacklistDialog(restaurant)}
                          title="Hide from future searches"
                        >
                          <Ban className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Check for Closed Restaurants */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <RefreshCw className="h-5 w-5" />
            Check Restaurant Status
          </CardTitle>
          <CardDescription>
            Check if existing restaurants are permanently closed
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            onClick={checkClosedRestaurants}
            disabled={isCheckingClosed}
            className="w-full"
            variant="outline"
          >
            {isCheckingClosed ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Checking Status...
              </>
            ) : (
              <>
                <RefreshCw className="h-4 w-4 mr-2" />
                Check All Restaurant Status
              </>
            )}
          </Button>

          {/* Closed Restaurants Results */}
          {closedRestaurants.length > 0 && (
            <div className="space-y-4">
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                  Google reports {closedRestaurants.length}{" "}
                  {closedRestaurants.length === 1 ? "restaurant" : "restaurants"}{" "}
                  as closed or missing. Only a permanent closure can be marked
                  here; the rest need someone to check.
                </AlertDescription>
              </Alert>

              <div className="space-y-3">
                {closedRestaurants.map((restaurant) => (
                  <div
                    key={restaurant.id}
                    className="border rounded-lg p-4 space-y-2"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <h5 className="font-medium">{restaurant.name}</h5>
                        <div className="flex gap-2 mt-2">
                          <Badge variant="outline">
                            Current: {restaurant.current_status}
                          </Badge>
                          <Badge variant="destructive">
                            Google: {restaurant.google_status}
                          </Badge>
                        </div>
                      </div>
                      {restaurant.google_status === "CLOSED_PERMANENTLY" ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => markAsClosed(restaurant)}
                          className="ml-4"
                        >
                          <XCircle className="h-4 w-4 mr-1" />
                          Mark Closed
                        </Button>
                      ) : (
                        // Temporarily closed or not found on Google isn't a
                        // closure: a renovation or a moved listing would drop
                        // an open restaurant from the site and the sitemap.
                        <Badge variant="outline" className="ml-4 whitespace-nowrap">
                          Needs review
                        </Badge>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {closedRestaurants.length === 0 && !isCheckingClosed && hasCheckedStatus && (
            <Alert>
              <CheckCircle className="h-4 w-4" />
              <AlertDescription>
                Google lists every checked restaurant as operating.
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      {/* Blacklist Management */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Ban className="h-5 w-5" />
                Blacklist Management
              </CardTitle>
              <CardDescription>
                Manage places that should be excluded from search results
              </CardDescription>
            </div>
            <Button
              variant="outline"
              onClick={() => {
                setShowBlacklist(!showBlacklist);
                if (!showBlacklist && blacklist.length === 0) {
                  loadBlacklist();
                }
              }}
            >
              {showBlacklist ? (
                <>
                  <EyeOff className="h-4 w-4 mr-2" />
                  Hide Blacklist
                </>
              ) : (
                <>
                  <Eye className="h-4 w-4 mr-2" />
                  View Blacklist
                </>
              )}
            </Button>
          </div>
        </CardHeader>
        {showBlacklist && (
          <CardContent className="space-y-4">
            {isLoadingBlacklist ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
            ) : blacklist.length === 0 ? (
              <Alert>
                <Info className="h-4 w-4" />
                <AlertDescription>
                  No blacklisted places. Use the ban icon on search results to
                  hide unwanted places.
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-3">
                <div className="text-sm text-muted-foreground">
                  {blacklist.length} place{blacklist.length !== 1 ? "s" : ""}{" "}
                  blacklisted
                </div>
                {blacklist.map((entry) => (
                  <div
                    key={entry.id}
                    className="border rounded-lg p-4 space-y-2"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <h5 className="font-medium">{entry.restaurant_name}</h5>
                        {entry.formatted_address && (
                          <p className="text-sm text-muted-foreground flex items-center gap-1">
                            <SpriteIcon name="map-pin" className="h-3 w-3" />
                            {entry.formatted_address}
                          </p>
                        )}
                        <div className="flex gap-2 mt-2">
                          <Badge variant="secondary">
                            {BLACKLIST_CATEGORIES.find(
                              (c) => c.value === entry.reason_category
                            )?.label || entry.reason_category}
                          </Badge>
                        </div>
                        <p className="text-sm text-muted-foreground mt-1">
                          {entry.reason}
                        </p>
                        <p className="text-xs text-muted-foreground mt-1">
                          Blocked:{" "}
                          {new Date(entry.blocked_at).toLocaleDateString()}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => removeFromBlacklist(entry)}
                        title="Remove from blacklist"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        )}
      </Card>

      {/* Blacklist Dialog */}
      <Dialog open={blacklistDialogOpen} onOpenChange={setBlacklistDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add to Blacklist</DialogTitle>
            <DialogDescription>
              This place will be hidden from future search results.
            </DialogDescription>
          </DialogHeader>

          {selectedForBlacklist && (
            <div className="space-y-4">
              <div className="border rounded-lg p-3 bg-muted/50">
                <p className="font-medium">{selectedForBlacklist.name}</p>
                <p className="text-sm text-muted-foreground">
                  {selectedForBlacklist.formatted_address}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="blacklist-category">Category</Label>
                <Select
                  value={blacklistCategory}
                  onValueChange={(value: BlacklistCategory) =>
                    setBlacklistCategory(value)
                  }
                >
                  <SelectTrigger id="blacklist-category">
                    <SelectValue placeholder="Select a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {BLACKLIST_CATEGORIES.map((cat) => (
                      <SelectItem key={cat.value} value={cat.value}>
                        {cat.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="blacklist-reason">Reason</Label>
                <Textarea
                  id="blacklist-reason"
                  placeholder="Why should this place be hidden? (e.g., 'This is a gas station convenience store, not a restaurant')"
                  value={blacklistReason}
                  onChange={(e) => setBlacklistReason(e.target.value)}
                  rows={3}
                />
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setBlacklistDialogOpen(false);
                setSelectedForBlacklist(null);
                setBlacklistReason("");
              }}
            >
              Cancel
            </Button>
            <Button onClick={addToBlacklist} disabled={!blacklistReason.trim()}>
              <Ban className="h-4 w-4 mr-2" />
              Add to Blacklist
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
