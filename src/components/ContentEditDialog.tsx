import React, { useState, useEffect, useCallback, useId } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Switch } from "./ui/switch";
import { Badge } from "./ui/badge";
import { Alert, AlertDescription } from "./ui/alert";
import { CalendarIcon, Save, X, Plus, Trash2, CheckCircle2, Lock } from "lucide-react";
import { Calendar } from "./ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import type { TablesUpdate } from "@/integrations/supabase/types";
import { toast } from "@/lib/toast";
import { useVenueMatcher, KnownVenue } from "@/hooks/useKnownVenues";
import { createLogger } from '@/lib/logger';
import { buildContentEditPayload, SELECT_NONE } from "@/lib/contentEditPayload";
import { checkReservationLink, RESERVATION_PROVIDERS } from "@/lib/reservations";
import { handleError } from "@/lib/errorHandler";
import { describeFieldLock, RESTAURANT_TABLE_CONTENT_TYPES } from "@/lib/restaurantFieldLocks";
import { useRestaurantFieldLocks } from "@/hooks/useRestaurantFieldLocks";
import { SpriteIcon } from "@/components/ui/SpriteIcon";

const log = createLogger('ContentEditDialog');

// The venue match fills these in without a visible field.
const EVENT_EXTRA_KEYS = ["latitude", "longitude"] as const;
// Hotels edit their slug through a configured field.
const HOTEL_ALLOWED_PROTECTED = ["slug"] as const;
// Restaurant fields the admin list does not select; read when the dialog opens.
const RESTAURANT_LOADED_KEYS = ["reservation_url", "reservation_provider"] as const;

type ContentType = "event" | "restaurant" | "attraction" | "playground" | "restaurant_opening" | "hotel";

interface ContentEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contentType: ContentType;
  item: any;
  onSave: () => void;
}

const fieldConfigs = {
  event: {
    fields: [
      { key: "title", label: "Title", type: "text", required: true },
      { key: "location", label: "Location", type: "text", required: true },
      { key: "venue", label: "Venue", type: "text" },
      { key: "date", label: "Date", type: "datetime" },
      { key: "price", label: "Price", type: "text" },
      { key: "category", label: "Category", type: "select", options: ["General", "Art", "Sports", "Music", "Food", "Entertainment"] },
      { key: "original_description", label: "Original Description", type: "textarea" },
      { key: "enhanced_description", label: "Enhanced Description", type: "textarea" },
      { key: "image_url", label: "Image URL", type: "url" },
      { key: "source_url", label: "Source URL", type: "url" },
      { key: "is_featured", label: "Featured", type: "boolean" },
      { key: "is_enhanced", label: "Enhanced", type: "boolean" },
    ]
  },
  restaurant: {
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "location", label: "Location", type: "text" },
      { key: "phone", label: "Phone", type: "text" },
      { key: "website", label: "Website", type: "url" },
      { key: "cuisine", label: "Cuisine", type: "text" },
      { key: "price_range", label: "Price Range", type: "select", options: ["$", "$$", "$$$", "$$$$"] },
      { key: "description", label: "Description", type: "textarea" },
      { key: "rating", label: "Rating", type: "number", min: 0, max: 5, step: 0.1 },
      { key: "image_url", label: "Image URL", type: "url" },
      // WEB-BE-070: the curated booking link (WEB-FEAT-024). Google publishes
      // no booking URL, so nothing else writes these; the Reserve button
      // prefers this over the Google listing. Provider values are the CHECK
      // list in migration 20260909000001.
      { key: "reservation_url", label: "Reservation URL", type: "url" },
      {
        key: "reservation_provider",
        label: "Reservation Provider",
        type: "select",
        options: [SELECT_NONE, ...RESERVATION_PROVIDERS],
      },
      { key: "opening_date", label: "Opening Date (Exact)", type: "date" },
      { key: "opening_timeframe", label: "Opening Timeframe (e.g., Summer 2025)", type: "text" },
      { key: "status", label: "Status", type: "select", options: ["open", "opening_soon", "newly_opened", "announced", "closed"] },
      { key: "is_featured", label: "Featured", type: "boolean" },
    ]
  },
  attraction: {
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "location", label: "Location", type: "text" },
      { key: "website", label: "Website", type: "url" },
      { key: "type", label: "Type", type: "select", options: ["Museum", "Park", "Entertainment", "Historic", "Cultural", "Natural", "Other"] },
      { key: "description", label: "Description", type: "textarea" },
      { key: "rating", label: "Rating", type: "number", min: 0, max: 5, step: 0.1 },
      { key: "image_url", label: "Image URL", type: "url" },
      { key: "is_featured", label: "Featured", type: "boolean" },
    ]
  },
  playground: {
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "location", label: "Location", type: "text" },
      { key: "description", label: "Description", type: "textarea" },
      { key: "age_range", label: "Age Range", type: "select", options: ["0-2 years", "2-5 years", "5-12 years", "All Ages"] },
      { key: "amenities", label: "Amenities", type: "array" },
      { key: "rating", label: "Rating", type: "number", min: 0, max: 5, step: 0.1 },
      { key: "image_url", label: "Image URL", type: "url" },
      { key: "is_featured", label: "Featured", type: "boolean" },
    ]
  },
  restaurant_opening: {
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "location", label: "Location", type: "text" },
      { key: "cuisine", label: "Cuisine", type: "text" },
      { key: "opening_date", label: "Opening Date (Exact)", type: "date" },
      { key: "opening_timeframe", label: "Opening Timeframe (e.g., Summer 2025)", type: "text" },
      { key: "status", label: "Status", type: "select", options: ["open", "opening_soon", "newly_opened", "announced", "closed"] },
      { key: "description", label: "Description", type: "textarea" },
      { key: "source_url", label: "Source URL", type: "url" },
    ]
  },
  hotel: {
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "slug", label: "Slug", type: "text", required: true },
      { key: "short_description", label: "Short Description", type: "text" },
      { key: "description", label: "Description", type: "textarea" },
      { key: "address", label: "Address", type: "text", required: true },
      { key: "city", label: "City", type: "text" },
      { key: "state", label: "State", type: "text" },
      { key: "zip", label: "ZIP", type: "text" },
      { key: "area", label: "Area", type: "select", options: ["Downtown", "West Des Moines", "Waukee", "Ankeny", "Urbandale", "Altoona", "Johnston", "Clive", "Ames", "Other"] },
      { key: "phone", label: "Phone", type: "text" },
      { key: "email", label: "Email", type: "text" },
      { key: "website", label: "Website", type: "url" },
      { key: "affiliate_url", label: "Affiliate URL", type: "url" },
      { key: "affiliate_provider", label: "Affiliate Provider", type: "select", options: ["Partnerize", "Awin", "Commission Junction", "Booking.com", "Hotels.com", "TripAdvisor", "Direct", "Other"] },
      { key: "image_url", label: "Image URL", type: "url" },
      { key: "star_rating", label: "Star Rating", type: "number", min: 1, max: 5, step: 0.5 },
      { key: "price_range", label: "Price Range", type: "select", options: ["$", "$$", "$$$", "$$$$"] },
      { key: "avg_nightly_rate", label: "Avg Nightly Rate ($)", type: "number", min: 0, max: 9999, step: 1 },
      { key: "hotel_type", label: "Hotel Type", type: "select", options: ["Hotel", "Boutique Hotel", "Motel", "Resort", "B&B", "Extended Stay"] },
      { key: "chain_name", label: "Chain/Sub-Brand", type: "text" },
      { key: "brand_parent", label: "Brand Parent Company", type: "select", options: ["Hilton", "Marriott", "IHG", "Hyatt", "Choice", "Wyndham", "Best Western", "Drury", "Independent"] },
      { key: "total_rooms", label: "Total Rooms", type: "number", min: 0, max: 9999, step: 1 },
      { key: "check_in_time", label: "Check-in Time", type: "text" },
      { key: "check_out_time", label: "Check-out Time", type: "text" },
      { key: "amenities", label: "Amenities", type: "array" },
      { key: "is_featured", label: "Featured", type: "boolean" },
      { key: "is_active", label: "Active", type: "boolean" },
    ]
  }
};

export default function ContentEditDialog({
  open,
  onOpenChange,
  contentType,
  item,
  onSave
}: ContentEditDialogProps) {
  const [formData, setFormData] = useState<any>({});
  const [isLoading, setIsLoading] = useState(false);
  const [newAmenity, setNewAmenity] = useState("");
  const [matchedVenue, setMatchedVenue] = useState<KnownVenue | null>(null);
  const [venueAutoFilled, setVenueAutoFilled] = useState(false);
  // Each field's Label points at this id; field.key alone could collide with
  // another id on the admin page behind the dialog.
  const idPrefix = useId();
  const fieldId = (key: string) => `${idPrefix}-${key}`;

  const config = fieldConfigs[contentType];

  // WEB-BE-069: fields a person set on a restaurant are locked against the
  // Google enrichment. Only existing rows stored in restaurants have locks.
  const lockTargetId =
    !item?.isNew && item?.id && (RESTAURANT_TABLE_CONTENT_TYPES as readonly string[]).includes(contentType)
      ? String(item.id)
      : null;
  const fieldLocks = useRestaurantFieldLocks(open ? lockTargetId : null);
  const locks = fieldLocks.result?.status === "ok" ? fieldLocks.result.locks : {};

  const handleUnlock = async (fieldKey: string, label: string) => {
    try {
      await fieldLocks.unlockField(fieldKey);
      toast.success(`${label} unlocked. The next Google enrichment can update it.`);
    } catch (error) {
      handleError(error, { component: "ContentEditDialog", action: "unlockField" });
      toast.error(`Could not unlock ${label}: ${(error as Error).message}`);
    }
  };
  const { findVenue, getAutoFillData, isReady: venuesReady } = useVenueMatcher();

  // Check for venue match when venue field changes (for events)
  const checkVenueMatch = useCallback((venueText: string) => {
    if (contentType !== "event" || !venuesReady || !venueText) {
      setMatchedVenue(null);
      return;
    }
    const venue = findVenue(venueText);
    setMatchedVenue(venue);
  }, [contentType, venuesReady, findVenue]);

  // Auto-fill venue data (only fills empty fields)
  const handleAutoFillVenue = useCallback(() => {
    if (!matchedVenue) return;

    const autoFillData = getAutoFillData(matchedVenue);

    setFormData((prev: any) => {
      const updated = { ...prev };

      // Only fill empty fields
      if (!updated.location && autoFillData.location) {
        updated.location = autoFillData.location;
      }
      if (!updated.venue && autoFillData.venue) {
        updated.venue = autoFillData.venue;
      }
      if (!updated.latitude && autoFillData.latitude) {
        updated.latitude = autoFillData.latitude;
      }
      if (!updated.longitude && autoFillData.longitude) {
        updated.longitude = autoFillData.longitude;
      }

      return updated;
    });

    setVenueAutoFilled(true);
    toast.success(`Auto-filled venue data from "${matchedVenue.name}"`);
  }, [matchedVenue, getAutoFillData]);

  useEffect(() => {
    if (item && open) {
      // Initialize form data with item values
      const initialData = { ...item };

      // Handle date formatting for date/datetime fields
      config.fields.forEach(field => {
        if ((field.type === "date" || field.type === "datetime") && initialData[field.key]) {
          initialData[field.key] = new Date(initialData[field.key]);
        }
        if (field.type === "array" && !initialData[field.key]) {
          initialData[field.key] = [];
        }
        // Ensure all configured fields exist in form data, even if null/undefined
        if (!(field.key in initialData)) {
          initialData[field.key] = null;
        }
      });

      log.debug('initForm', 'Initialized form data', { data: initialData });
      setFormData(initialData);

      // Reset venue matching state
      setMatchedVenue(null);
      setVenueAutoFilled(false);

      // Check for venue match if this is an event with a venue
      if (contentType === "event" && initialData.venue) {
        checkVenueMatch(initialData.venue);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item, open, config.fields, contentType]);

  // WEB-BE-070: the admin restaurant list does not select the reservation
  // columns, so the dialog reads them for the row it opened. They become part
  // of the "original" the payload diffs against, so an untouched value is not
  // re-sent, and a stored link shows in the form instead of an empty box.
  const [loadedExtras, setLoadedExtras] = useState<Record<string, unknown>>({});
  useEffect(() => {
    setLoadedExtras({});
    if (!open || contentType !== "restaurant" || item?.isNew || !item?.id) return;
    const missing = RESTAURANT_LOADED_KEYS.filter((k) => !(k in item));
    if (missing.length === 0) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase
        .from("restaurants")
        .select(missing.join(", ") as "id")
        .eq("id", item.id)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        handleError(error, { component: "ContentEditDialog", action: "loadReservationFields" });
        return;
      }
      const extras = (data ?? {}) as Record<string, unknown>;
      setLoadedExtras(extras);
      setFormData((prev: Record<string, unknown>) => {
        const next = { ...prev };
        for (const key of missing) {
          if (next[key] == null && extras[key] != null) next[key] = extras[key];
        }
        return next;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [item, open, contentType]);

  const handleFieldChange = (fieldKey: string, value: any) => {
    setFormData((prev: any) => ({
      ...prev,
      [fieldKey]: value
    }));

    // Check for venue match when venue field changes
    if (fieldKey === "venue" && contentType === "event") {
      setVenueAutoFilled(false);
      checkVenueMatch(value);
    }
  };

  const handleArrayAdd = (fieldKey: string) => {
    if (newAmenity.trim()) {
      setFormData(prev => ({
        ...prev,
        [fieldKey]: [...(prev[fieldKey] || []), newAmenity.trim()]
      }));
      setNewAmenity("");
    }
  };

  const handleArrayRemove = (fieldKey: string, index: number) => {
    setFormData(prev => ({
      ...prev,
      [fieldKey]: prev[fieldKey].filter((_: any, i: number) => i !== index)
    }));
  };

  const getTableName = (type: ContentType):
    "restaurants" | "events" | "attractions" | "playgrounds" | "restaurant_openings" | "hotels" => {
    switch (type) {
      case 'restaurant': return 'restaurants';
      case 'event': return 'events';
      case 'attraction': return 'attractions';
      case 'playground': return 'playgrounds';
      case 'restaurant_opening': return 'restaurants'; // Restaurant openings are stored in restaurants table
      case 'hotel': return 'hotels';
      default:
        throw new Error(`Unknown content type: ${type}`);
    }
  };

  const handleSave = async () => {
    setIsLoading(true);
    try {
      // An edit sends only the configured fields that changed and never the
      // protected columns (sponsorship, hours, closure, merge state), so a
      // stale list row cannot overwrite them (WEB-BE-067).
      const saveData = buildContentEditPayload({
        fields: config.fields,
        original: { ...item, ...loadedExtras },
        current: formData,
        isNew: Boolean(item.isNew),
        extraKeys: contentType === "event" ? EVENT_EXTRA_KEYS : [],
        allowedProtected: contentType === "hotel" ? HOTEL_ALLOWED_PROTECTED : [],
      });

      // WEB-FEAT-105: the provider comes from the link's host. Picking
      // "direct" here is the admin vouching for a host we do not know.
      if (contentType === "restaurant" && RESTAURANT_LOADED_KEYS.some((k) => k in saveData)) {
        if (!item.isNew && !("reservation_url" in item) && !("reservation_url" in loadedExtras)) {
          throw new Error("the stored reservation link did not load, so it cannot be edited. Reopen this restaurant.");
        }
        const link = checkReservationLink(formData.reservation_url, {
          website: formData.website,
          confirmedDirect: formData.reservation_provider === "direct",
        });
        if ("error" in link) {
          throw new Error(link.needsConfirm ? `${link.error} To confirm, set Reservation Provider to direct.` : link.error);
        }
        saveData.reservation_url = link.url;
        saveData.reservation_provider = link.provider;
      }

      log.debug('save', 'Original form data', { formData, contentType, isNew: item.isNew });

      if (!item.isNew && Object.keys(saveData).length === 0) {
        toast.info('Nothing has changed yet.');
        return;
      }

      log.debug('save', 'Save data after processing', { data: saveData });

      const tableName = getTableName(contentType);
      log.debug('save', 'Table name', { tableName });

      let result, error;

      if (item.isNew) {
        // Creating a new item
        log.debug('save', 'Creating new item');
        const createResult = await supabase
          .from(tableName)
          // The keys come from this content type's form at runtime, and the
          // client types the insert as every candidate table's required
          // columns at once, which no single row satisfies. Before WEB-BE-067
          // this went through untyped (formData is any); the cast keeps that
          // behaviour without spreading any further.
          .insert(saveData as never)
          .select();
        
        result = createResult.data;
        error = createResult.error;
      } else {
        // Updating existing item
        log.debug('save', 'Updating existing item', { itemId: item.id });
        
        // First check if the record exists
        const { data: existingRecord, error: checkError } = await supabase
          .from(tableName)
          .select('*')
          .eq('id', item.id)
          .maybeSingle();

        log.debug('save', 'Existing record check', { existingRecord, checkError });

        if (!existingRecord) {
          log.error('save', 'Record not found in table', { tableName });
          throw new Error(`Record with ID ${item.id} not found in ${tableName} table`);
        }

        log.debug('save', 'Full existing record and update fields', { existingRecord, fields: Object.keys(saveData), saveData });

        const updateResult = await supabase
          .from(tableName)
          .update(saveData as TablesUpdate<typeof tableName>)
          .eq('id', item.id)
          .select();
        
        result = updateResult.data;
        error = updateResult.error;
      }

      log.debug('save', 'Supabase response', { result, error });

      if (error) {
        log.error('save', 'Supabase error details', { data: error });
        throw error;
      }

      if (!result || result.length === 0) {
        log.error('save', 'No rows were affected');
        throw new Error(`No rows were ${item.isNew ? 'created' : 'updated'}.`);
      }

      log.info('save', 'Save successful', { data: result });

      // WEB-BE-069: lock what the admin just changed, so the next Google
      // enrichment does not undo it. The database keeps only the lockable
      // fields. The edit itself is already saved, so a failure here is
      // reported and does not undo it.
      if (lockTargetId) {
        try {
          await fieldLocks.lockFields(Object.keys(saveData));
        } catch (lockError) {
          handleError(lockError, { component: "ContentEditDialog", action: "lockFields" });
          toast.warning(
            `Saved, but the change is not protected from Google enrichment: ${(lockError as Error).message}`,
          );
        }
      }
      const action = item.isNew ? 'created' : 'updated';
      toast.success(`${contentType.charAt(0).toUpperCase() + contentType.slice(1)} ${action} successfully!`);
      onSave();
      onOpenChange(false);
    } catch (error) {
      log.error('save', 'Save error', { data: error });
      toast.error('Failed to save: ' + (error as Error).message);
    } finally {
      setIsLoading(false);
    }
  };

  const renderField = (field: any) => {
    const value = formData[field.key];
    const id = fieldId(field.key);

    switch (field.type) {
      case "text":
      case "url":
        return (
          <Input
            id={id}
            value={value || ""}
            onChange={(e) => handleFieldChange(field.key, e.target.value)}
            placeholder={`Enter ${field.label.toLowerCase()}`}
            required={field.required}
          />
        );

      case "number":
        return (
          <Input
            id={id}
            type="number"
            value={value || ""}
            onChange={(e) => handleFieldChange(field.key, parseFloat(e.target.value) || 0)}
            min={field.min}
            max={field.max}
            step={field.step}
            placeholder={`Enter ${field.label.toLowerCase()}`}
          />
        );

      case "textarea":
        return (
          <Textarea
            id={id}
            value={value || ""}
            onChange={(e) => handleFieldChange(field.key, e.target.value)}
            placeholder={`Enter ${field.label.toLowerCase()}`}
            rows={3}
          />
        );

      case "select":
        return (
          <Select
            value={value || ""}
            onValueChange={(val) => handleFieldChange(field.key, val)}
          >
            <SelectTrigger id={id}>
              <SelectValue placeholder={`Select ${field.label.toLowerCase()}`} />
            </SelectTrigger>
            <SelectContent>
              {field.options?.map((option: string) => (
                <SelectItem key={option} value={option}>
                  {option === SELECT_NONE ? "None" : option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );

      case "boolean":
        return (
          <div className="flex items-center space-x-2">
            <Switch
              id={id}
              checked={value || false}
              onCheckedChange={(checked) => handleFieldChange(field.key, checked)}
            />
            <Label>{value ? "Yes" : "No"}</Label>
          </div>
        );

      case "date":
        return (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className={cn(
                  "w-full justify-start text-left font-normal",
                  !value && "text-muted-foreground"
                )}
              >
                <CalendarIcon className="mr-2 h-4 w-4" />
                {value ? format(value, "PPP") : <span>Pick a date</span>}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0">
              <Calendar
                mode="single"
                selected={value}
                onSelect={(date) => handleFieldChange(field.key, date)}
                initialFocus
              />
            </PopoverContent>
          </Popover>
        );

      case "datetime":
        return (
          <div className="space-y-2">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(
                    "w-full justify-start text-left font-normal",
                    !value && "text-muted-foreground"
                  )}
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {value ? format(value, "PPP") : <span>Pick a date</span>}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0">
                <Calendar
                  mode="single"
                  selected={value}
                  onSelect={(date) => {
                    if (date) {
                      const currentTime = value || new Date();
                      date.setHours(currentTime.getHours(), currentTime.getMinutes());
                      handleFieldChange(field.key, date);
                    }
                  }}
                  initialFocus
                />
              </PopoverContent>
            </Popover>
            <div className="flex gap-2">
              <Input
                type="time"
                aria-label={`${field.label} time`}
                value={value ? format(value, "HH:mm") : ""}
                onChange={(e) => {
                  const [hours, minutes] = e.target.value.split(':');
                  const newDate = value ? new Date(value) : new Date();
                  newDate.setHours(parseInt(hours), parseInt(minutes));
                  handleFieldChange(field.key, newDate);
                }}
              />
            </div>
          </div>
        );

      case "array":
        return (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Input
                id={id}
                value={newAmenity}
                onChange={(e) => setNewAmenity(e.target.value)}
                placeholder="Add new amenity"
                onKeyPress={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleArrayAdd(field.key);
                  }
                }}
              />
              <Button aria-label={`Add ${field.label}`}
                type="button"
                size="sm"
                onClick={() => handleArrayAdd(field.key)}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {(value || []).map((item: string, index: number) => (
                <Badge key={index} variant="secondary" className="flex items-center gap-1">
                  {item}
                  <Button aria-label={`Remove ${item}`}
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-4 w-4 p-0"
                    onClick={() => handleArrayRemove(field.key, index)}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </Badge>
              ))}
            </div>
          </div>
        );

      default:
        return (
          <Input
            id={id}
            value={value || ""}
            onChange={(e) => handleFieldChange(field.key, e.target.value)}
            placeholder={`Enter ${field.label.toLowerCase()}`}
          />
        );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {item.isNew ? 'Create' : 'Edit'} {contentType.charAt(0).toUpperCase() + contentType.slice(1).replace('_', ' ')}
          </DialogTitle>
          <DialogDescription>
            {item.isNew 
              ? `Add a new ${contentType.replace('_', ' ')} record. Fill out the form and click save.`
              : `Make changes to this ${contentType.replace('_', ' ')} record. Click save when you're done.`
            }
          </DialogDescription>
        </DialogHeader>

        {fieldLocks.result?.status === "unavailable" && (
          <p className="text-xs text-muted-foreground">
            Field locks unavailable - {fieldLocks.result.reason}. Saving still works.
          </p>
        )}

        <div className="grid gap-4 py-4">
          {config.fields.map((field) => (
            <div key={field.key} className="grid gap-2">
              <Label htmlFor={fieldId(field.key)} className="text-sm font-medium">
                {field.label}
                {field.required && <span className="text-red-500 ml-1">*</span>}
              </Label>
              {renderField(field)}

              {locks[field.key] && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    {describeFieldLock(locks[field.key])}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={fieldLocks.isUpdating}
                    onClick={() => handleUnlock(field.key, field.label)}
                    aria-label={`Unlock ${field.label} so Google can update it`}
                  >
                    Unlock
                  </Button>
                </div>
              )}

              {/* Show venue match alert after venue field */}
              {field.key === "venue" && matchedVenue && !venueAutoFilled && (
                <Alert className="mt-2 border-green-200 bg-green-50">
                  <SpriteIcon name="map-pin" className="h-4 w-4 text-green-600" />
                  <AlertDescription className="flex items-center justify-between">
                    <div className="text-sm">
                      <span className="font-medium text-green-800">
                        Matched: {matchedVenue.name}
                      </span>
                      {matchedVenue.address && (
                        <span className="text-green-600 ml-2">
                          ({matchedVenue.address}, {matchedVenue.city})
                        </span>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="ml-4 border-green-300 text-green-700 hover:bg-green-100"
                      onClick={handleAutoFillVenue}
                    >
                      <CheckCircle2 className="h-3 w-3 mr-1" />
                      Auto-fill
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {/* Show confirmation after auto-fill */}
              {field.key === "venue" && venueAutoFilled && matchedVenue && (
                <Badge className="mt-2 bg-green-100 text-green-800 w-fit">
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Venue data applied from "{matchedVenue.name}"
                </Badge>
              )}
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={isLoading}
          >
            <Save className="h-4 w-4 mr-2" />
            {isLoading 
              ? (item.isNew ? "Creating..." : "Saving...") 
              : (item.isNew ? "Create" : "Save Changes")
            }
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}