import { useState, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
import { toast } from '@/lib/toast';
import { createLogger } from '@/lib/logger';
import { handleError } from '@/lib/errorHandler';
import { fromUnknownTable } from "@/integrations/supabase/unknownTable";

const log = createLogger('useTripPlanner');

/**
 * Trip plan preferences
 */
export interface TripPreferences {
  interests?: string[];
  budget?: 'budget' | 'moderate' | 'splurge' | 'any';
  pace?: 'relaxed' | 'moderate' | 'packed';
  groupSize?: number;
  hasChildren?: boolean;
  childAges?: number[];
  accessibilityNeeds?: string[];
  dietaryRestrictions?: string[];
  mustSee?: string[];
  avoidCategories?: string[];
}

/**
 * Trip plan item from the database
 */
export interface TripPlanItem {
  item_id: string;
  day_number: number;
  order_index: number;
  item_type: 'event' | 'restaurant' | 'attraction' | 'custom' | 'transport' | 'break';
  title: string;
  description: string | null;
  location: string | null;
  start_time: string | null;
  end_time: string | null;
  duration_minutes: number | null;
  notes: string | null;
  estimated_cost: string | null;
  booking_url: string | null;
  is_confirmed: boolean;
  ai_suggested: boolean;
  ai_reason: string | null;
  content_details: {
    type: 'event' | 'restaurant' | 'attraction';
    id: string;
    [key: string]: unknown;
  } | null;
}

/**
 * Trip plan from the database
 */
export interface TripPlan {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string;
  preferences: TripPreferences;
  status: 'draft' | 'finalized' | 'in_progress' | 'completed' | 'archived';
  is_public: boolean;
  share_code: string | null;
  ai_generated: boolean;
  total_estimated_cost: string | null;
  created_at: string;
  updated_at: string;
  items?: TripPlanItem[];
  tips?: string[];
  packingList?: string[];
}

/**
 * Interest options for trip planning
 */
export const TRIP_INTERESTS = [
  { value: 'music', label: 'Live Music & Concerts' },
  { value: 'food', label: 'Food & Dining' },
  { value: 'outdoors', label: 'Outdoor Activities' },
  { value: 'arts', label: 'Arts & Culture' },
  { value: 'sports', label: 'Sports & Recreation' },
  { value: 'nightlife', label: 'Nightlife & Bars' },
  { value: 'shopping', label: 'Shopping' },
  { value: 'history', label: 'History & Museums' },
  { value: 'family', label: 'Family Activities' },
  { value: 'wellness', label: 'Wellness & Relaxation' },
];

/**
 * Budget options
 */
export const BUDGET_OPTIONS = [
  { value: 'budget', label: 'Budget-Friendly', description: 'Free events, $-$$ restaurants' },
  { value: 'moderate', label: 'Moderate', description: 'Mix of free and paid, $$-$$$ dining' },
  { value: 'splurge', label: 'Splurge', description: 'Premium experiences, $$$-$$$$ dining' },
  { value: 'any', label: 'No Preference', description: 'Include all price ranges' },
];

/**
 * Pace options
 */
export const PACE_OPTIONS = [
  { value: 'relaxed', label: 'Relaxed', description: '2-3 activities per day, plenty of downtime' },
  { value: 'moderate', label: 'Moderate', description: '3-4 activities per day, balanced' },
  { value: 'packed', label: 'Packed', description: '5+ activities per day, maximize experiences' },
];

/**
 * Hook for AI Trip Planner functionality
 *
 * @example
 * const { generateItinerary, tripPlans, isGenerating } = useTripPlanner();
 *
 * // Generate a new itinerary
 * await generateItinerary({
 *   startDate: '2025-01-15',
 *   endDate: '2025-01-17',
 *   preferences: {
 *     interests: ['food', 'music'],
 *     budget: 'moderate',
 *     pace: 'relaxed',
 *   }
 * });
 */
export function useTripPlanner() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [selectedTrip, setSelectedTrip] = useState<TripPlan | null>(null);

  // Fetch user's trip plans
  const {
    data: tripPlans,
    isLoading: isLoadingTrips,
    error: tripsError,
    refetch: refetchTrips,
  } = useQuery({
    queryKey: ['trip-plans', user?.id],
    queryFn: async (): Promise<TripPlan[]> => {
      if (!user) return [];

      // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
      const plansQuery = fromUnknownTable('trip_plans');
      // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
      const { data, error } = await plansQuery.select('*').eq('user_id', user.id).order('created_at', { ascending: false });

      if (error) throw error;
      return (data || []) as unknown as TripPlan[];
    },
    enabled: !!user,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });

  // Generate a new itinerary
  const generateMutation = useMutation({
    mutationFn: async ({
      startDate,
      endDate,
      preferences,
    }: {
      startDate: string;
      endDate: string;
      preferences: TripPreferences;
    }) => {
      const { data, error } = await supabase.functions.invoke('generate-itinerary', {
        body: { startDate, endDate, preferences },
      });

      if (error) {
        // Surface the structured server body for upgrade/quota responses
        // (403 upgrade_required, 429 quota_exceeded) instead of the generic
        // "non-2xx" FunctionsHttpError message.
        const ctx = (error as { context?: Response }).context;
        if (ctx && typeof ctx.json === 'function') {
          const body = await ctx.json().catch(() => null) as
            | { error?: string; code?: string }
            | null;
          if (body?.error) {
            const err = new Error(body.error) as Error & { code?: string };
            if (body.code) err.code = body.code;
            throw err;
          }
        }
        throw error;
      }
      if (!data.success) throw new Error(data.error);

      return data;
    },
    onSuccess: (data) => {
      toast.success(`Itinerary "${data.tripPlan.title}" generated successfully!`);
      setSelectedTrip(data.tripPlan);
      queryClient.invalidateQueries({ queryKey: ['trip-plans', user?.id] });
    },
    // No toast here: the caller (TripPlanner handleGenerate) reports through
    // handleError, so a failed generate is reported once, not twice.
    onError: (error: Error) => {
      log.error('generateItinerary', 'Failed to generate itinerary', { error: error.message });
    },
  });

  // Fetch a specific trip with its items
  const fetchTripDetails = useCallback(async (tripId: string): Promise<TripPlan | null> => {
    // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
    const tripQuery = fromUnknownTable('trip_plans');
    // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
    const { data: tripData, error: tripError } = await tripQuery.select('*').eq('id', tripId).single();

    if (tripError) {
      log.error('fetchTripDetails', 'Error fetching trip', { error: tripError.message });
      return null;
    }

    // Fetch items using the RPC function — cast through unknown for strict compatibility
    // @ts-ignore -- RPC function not in generated types yet
    const { data: itemsData, error: itemsError } = await supabase.rpc('get_trip_itinerary', { p_trip_id: tripId });

    // plan-stay WP1 item 4: an items error used to come back as `items: []`,
    // which the page then rendered as "No itinerary items found" for a trip
    // whose stops simply failed to load. Let the caller show the error.
    if (itemsError) {
      throw new Error(`Couldn't load this trip's stops: ${itemsError.message}`);
    }

    return {
      ...(tripData as unknown as Record<string, unknown>),
      items: (itemsData as TripPlanItem[]) || [],
    } as unknown as TripPlan;
  }, []);

  // Update trip plan
  const updateTripMutation = useMutation({
    mutationFn: async ({
      tripId,
      updates,
    }: {
      tripId: string;
      updates: Partial<TripPlan>;
    }) => {
      // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
      const updateQuery = fromUnknownTable('trip_plans');
      // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
      const { data, error } = await updateQuery.update(updates as Record<string, unknown>).eq('id', tripId).select().single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success('Trip updated successfully');
      queryClient.invalidateQueries({ queryKey: ['trip-plans', user?.id] });
    },
    onError: (error: Error) => {
      toast.error(`Failed to update trip: ${error.message}`);
    },
  });

  // Delete trip plan
  const deleteTripMutation = useMutation({
    mutationFn: async (tripId: string) => {
      // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
      const deleteQuery = fromUnknownTable('trip_plans');
      // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
      const { error } = await deleteQuery.delete().eq('id', tripId);

      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Trip deleted');
      setSelectedTrip(null);
      queryClient.invalidateQueries({ queryKey: ['trip-plans', user?.id] });
    },
    onError: (error: Error) => {
      toast.error(`Failed to delete trip: ${error.message}`);
    },
  });

  // Update trip item
  const updateItemMutation = useMutation({
    mutationFn: async ({
      itemId,
      updates,
    }: {
      itemId: string;
      updates: Partial<TripPlanItem>;
    }) => {
      // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
      const itemUpdateQuery = fromUnknownTable('trip_plan_items');
      // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
      const { data, error } = await itemUpdateQuery.update(updates as Record<string, unknown>).eq('id', itemId).select().single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success('Item updated');
      if (selectedTrip) {
        fetchTripDetails(selectedTrip.id)
          .then(setSelectedTrip)
          .catch((error: unknown) => {
            log.error('updateItem', 'Failed to refresh trip details', { error });
            toast.error('Failed to refresh trip. Please reload the page.');
          });
      }
    },
    onError: (error: Error) => {
      toast.error(`Failed to update item: ${error.message}`);
    },
  });

  // Reorder itinerary items (WEB-FEAT-011): persist new order_index values in
  // one go and refetch once (no per-swap toast/refetch noise).
  const reorderItemsMutation = useMutation({
    mutationFn: async (
      swaps: { id: string; order_index: number }[]
    ) => {
      // A PostgREST failure resolves with { error } rather than rejecting, so
      // Promise.all alone reported a failed reorder as a success.
      const results = (await Promise.all(
        swaps.map((s) =>
          // @ts-ignore -- Supabase SDK deep-type instantiation under strict mode
          fromUnknownTable('trip_plan_items').update({ order_index: s.order_index }).eq('id', s.id)
        )
      )) as Array<{ error: { message: string } | null }>;
      const failed = results.find((r) => r?.error);
      if (failed?.error) throw new Error(failed.error.message);
    },
    onSuccess: () => {
      if (selectedTrip) {
        fetchTripDetails(selectedTrip.id)
          .then(setSelectedTrip)
          .catch((error: unknown) =>
            log.error('reorderItems', 'Failed to refresh trip details', { error })
          );
      }
    },
    onError: (error: Error) => {
      toast.error(`Failed to reorder: ${error.message}`);
    },
  });

  // Add custom item to trip
  const addItemMutation = useMutation({
    mutationFn: async ({
      tripId,
      item,
    }: {
      tripId: string;
      item: Partial<TripPlanItem>;
    }) => {
      // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
      const itemInsertQuery = fromUnknownTable('trip_plan_items');
      // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
      const { data, error } = await itemInsertQuery.insert({ trip_plan_id: tripId, ...(item as Record<string, unknown>) }).select().single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success('Item added to itinerary');
      if (selectedTrip) {
        fetchTripDetails(selectedTrip.id)
          .then(setSelectedTrip)
          .catch((error: unknown) => {
            log.error('addItem', 'Failed to refresh trip details', { error });
            toast.error('Failed to refresh trip. Please reload the page.');
          });
      }
    },
    onError: (error: Error) => {
      toast.error(`Failed to add item: ${error.message}`);
    },
  });

  // Remove item from trip
  const removeItemMutation = useMutation({
    mutationFn: async (itemId: string) => {
      // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
      const itemDeleteQuery = fromUnknownTable('trip_plan_items');
      // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
      const { error } = await itemDeleteQuery.delete().eq('id', itemId);

      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('Item removed');
      if (selectedTrip) {
        fetchTripDetails(selectedTrip.id)
          .then(setSelectedTrip)
          .catch((error: unknown) => {
            log.error('removeItem', 'Failed to refresh trip details', { error });
            toast.error('Failed to refresh trip. Please reload the page.');
          });
      }
    },
    onError: (error: Error) => {
      toast.error(`Failed to remove item: ${error.message}`);
    },
  });

  // Share trip
  const shareTripMutation = useMutation({
    mutationFn: async (tripId: string) => {
      // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
      const shareQuery = fromUnknownTable('trip_plans');
      // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
      const { data, error } = await shareQuery.update({ is_public: true }).eq('id', tripId).select('share_code').single();

      if (error) throw error;
      // generate-itinerary mints the code and swallows a failure to (null), so
      // a plan can exist without one; /trips/shared/null would be a dead link.
      const code = (data as unknown as { share_code: string | null }).share_code;
      if (!code) throw new Error('This plan has no share link yet');
      return code;
    },
    onSuccess: async (shareCode) => {
      const shareUrl = `${window.location.origin}/trips/shared/${shareCode}`;
      queryClient.invalidateQueries({ queryKey: ['trip-plans', user?.id] });
      // writeText rejects without focus or permission; the old un-awaited call
      // toasted "copied" either way (plan-stay WP1 item 4).
      try {
        await navigator.clipboard.writeText(shareUrl);
        toast.success('Share link copied to clipboard!');
      } catch (error) {
        handleError(error, { component: 'useTripPlanner', action: 'copyShareLink' });
        toast.message(`Share link: ${shareUrl}`);
      }
    },
    onError: (error: Error) => {
      toast.error(`Failed to share trip: ${error.message}`);
    },
  });

  // Fetch shared trip by code
  const fetchSharedTrip = useCallback(async (shareCode: string): Promise<TripPlan | null> => {
    // @ts-ignore -- Supabase SDK TS2589: deep type instantiation under strict mode
    const sharedQuery = fromUnknownTable('trip_plans');
    // @ts-ignore -- Supabase SDK TS2769: overload resolution under strict mode
    const { data, error } = await sharedQuery.select('*').eq('share_code', shareCode).eq('is_public', true).single();

    if (error) {
      log.error('fetchSharedTrip', 'Error fetching shared trip', { error: error.message });
      return null;
    }

    // Fetch items — cast through unknown for strict compatibility
    // @ts-ignore -- RPC function not in generated types yet
    const { data: itemsData, error: itemsError } = await supabase.rpc('get_trip_itinerary', { p_trip_id: (data as unknown as { id: string }).id });
    // A trip with its stops missing is not the trip; say it failed.
    if (itemsError) throw itemsError;

    return {
      ...(data as unknown as Record<string, unknown>),
      items: (itemsData as TripPlanItem[]) || [],
    } as unknown as TripPlan;
  }, []);

  // Group items by day
  const getItemsByDay = useCallback((items: TripPlanItem[]): Record<number, TripPlanItem[]> => {
    return items.reduce<Record<number, TripPlanItem[]>>((acc, item) => {
      const day = item.day_number;
      if (!acc[day]) acc[day] = [];
      acc[day]!.push(item);
      return acc;
    }, {});
  }, []);

  return {
    // Trip plans list
    tripPlans: tripPlans || [],
    isLoadingTrips,
    tripsError,
    refetchTrips,

    // Selected trip
    selectedTrip,
    setSelectedTrip,
    fetchTripDetails,

    // Generate itinerary
    generateItinerary: generateMutation.mutateAsync,
    isGenerating: generateMutation.isPending,

    // Trip CRUD
    updateTrip: updateTripMutation.mutateAsync,
    deleteTrip: deleteTripMutation.mutateAsync,

    // Item CRUD
    updateItem: updateItemMutation.mutateAsync,
    reorderItems: reorderItemsMutation.mutateAsync,
    addItem: addItemMutation.mutateAsync,
    removeItem: removeItemMutation.mutateAsync,

    // Sharing
    shareTrip: shareTripMutation.mutateAsync,
    fetchSharedTrip,

    // Helpers
    getItemsByDay,

    // Configuration
    interests: TRIP_INTERESTS,
    budgetOptions: BUDGET_OPTIONS,
    paceOptions: PACE_OPTIONS,
  };
}

