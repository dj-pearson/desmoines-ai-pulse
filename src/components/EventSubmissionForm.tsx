import { useState, useRef, useCallback, useEffect } from "react";
import { useController, useForm } from "react-hook-form";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Card, CardContent } from "./ui/card";
import { Calendar } from "./ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Badge } from "./ui/badge";
import { Alert, AlertDescription } from "./ui/alert";
import { CalendarIcon, X, Plus, Info, Upload, ImageIcon, Loader2, Trash2 } from "lucide-react";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { pickedDayToSubmissionDate } from "@/lib/submissionDate";
import { useSubmitEvent, useUpdateEvent, type UserSubmittedEvent } from "@/hooks/useUserSubmittedEvents";
import { useMediaUpload } from "@/hooks/useMediaUpload";
import { toast } from "@/lib/toast";
import { createLogger } from '@/lib/logger';
import { FormErrorSummary, useFormErrors } from "./ui/form-error-summary";
import { EVENT_CATEGORIES, isCanonicalCategory } from "@/lib/eventCategories";
import { SUBMISSION_REVIEW_COPY } from "@/lib/businessCopy";
import { SubmissionNotEditableError } from "@/lib/submissionActions";

const log = createLogger('EventSubmissionForm');

// WEB-BE-049. This used to be fourteen labels of its own - "Art & Culture",
// "Music & Concerts", "Community Service" - none of which any ingestion path
// produced and none of which the /events filter chips could ever show, because
// those come from SELECT DISTINCT over what the crawlers wrote. A visitor
// submitting an event picked from one vocabulary and their event was filed
// under another.

const POPULAR_TAGS = [
  "Free",
  "Family Friendly",
  "Live Music",
  "Food & Drink",
  "Outdoor",
  "Downtown",
  "Art",
  "Fitness",
  "Networking",
  "Festival",
  "Workshop",
  "Concert"
];

interface EventSubmissionFormProps {
  onSuccess?: () => void;
  editEvent?: UserSubmittedEvent;
  /**
   * Pre-fill from an earlier submission and send a NEW submission (an INSERT),
   * leaving the original untouched. For rows the owner can't edit in place:
   * declined ones, and ones sent back for changes until 20260926000001 lets
   * the owner update them. Ignored when editEvent is set.
   */
  copyFrom?: UserSubmittedEvent;
  /** Venues this account is the approved organizer for (LEAP-003). */
  organizerVenues?: string[];
}

/** A copied date only carries over while it's still today or later. */
function copiedDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date >= new Date(new Date().setHours(0, 0, 0, 0)) ? date : undefined;
}

/** The form's values for an earlier submission, or empty ones. */
function formValues(seed?: UserSubmittedEvent, date?: Date) {
  return {
    title: seed?.title || '',
    description: seed?.description || '',
    // An older label the list no longer offers would sit in the form unseen.
    category: isCanonicalCategory(seed?.category) ? (seed?.category as string) : '',
    date,
    start_time: seed?.start_time || '',
    end_time: seed?.end_time || '',
    venue: seed?.venue || '',
    location: seed?.location || '',
    address: seed?.address || '',
    price: seed?.price || '',
    website_url: seed?.website_url || '',
    contact_email: seed?.contact_email || '',
    contact_phone: seed?.contact_phone || '',
    image_url: seed?.image_url || '',
  };
}

type FormValues = ReturnType<typeof formValues>;

const SAVED_AND_HIDDEN = "Saved. Your event is off the site while we check the changes.";
const SAVED_NOT_LIVE = "Saved. We'll check the changes before the event goes on the site.";
/** The edit is stored either way, so this is a warning and not a failure. */
const TAKEDOWN_FAILED =
  "Your changes are saved, but we couldn't take the old version off the site. If the event was live, it still shows the old details. Edit it and save again to retry.";

export default function EventSubmissionForm({ onSuccess, editEvent, copyFrom, organizerVenues = [] }: EventSubmissionFormProps) {
  const isEditing = !!editEvent;
  const seed = editEvent ?? copyFrom;
  const [selectedTags, setSelectedTags] = useState<string[]>(seed?.tags || []);
  const [customTag, setCustomTag] = useState("");
  const [imagePreview, setImagePreview] = useState<string | null>(seed?.image_url || null);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string>(seed?.image_url || '');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { register, control, handleSubmit, formState: { errors, isSubmitted }, setValue, getValues, reset, setFocus } = useForm<FormValues>({
    defaultValues: formValues(seed, editEvent?.date ? new Date(editEvent.date) : copiedDate(copyFrom?.date)),
  });
  // Registered here in page order: a failed submit moves focus to the first
  // invalid field in registration order, and a field registered in a child
  // would come after every one below it.
  const titleField = register("title", { required: "Event title is required", maxLength: { value: 200, message: "Title must be 200 characters or less" } });
  const descriptionField = register("description", { required: "Please describe your event", maxLength: { value: 5000, message: "Description must be 5000 characters or less" } });
  const { field: category } = useController({ name: "category", control, rules: { required: "Choose a category" } });
  const { field: date } = useController({ name: "date", control, rules: { required: "Pick a date" } });
  const submitEvent = useSubmitEvent();
  const updateEvent = useUpdateEvent();
  const { upload, isUploading, progress, error: uploadError } = useMediaUpload();

  // The claims load after the form does, so this fills the field when they
  // arrive, and only while nobody has typed in it.
  const onlyVenue = !seed && organizerVenues.length === 1 ? organizerVenues[0] : null;
  useEffect(() => {
    if (onlyVenue && !getValues("venue")) setValue("venue", onlyVenue);
  }, [onlyVenue, getValues, setValue]);

  const formErrors = useFormErrors(errors as Record<string, { message?: string } | undefined>);

  const focusField = useCallback((field: string) => {
    try {
      setFocus(field as keyof FormValues);
    } catch {
      const el = document.getElementById(field);
      el?.focus();
    }
  }, [setFocus]);

  const addTag = (tag: string) => {
    const trimmed = tag.slice(0, 50);
    if (trimmed && !selectedTags.includes(trimmed) && selectedTags.length < 10) {
      setSelectedTags([...selectedTags, trimmed]);
    }
  };

  const removeTag = (tag: string) => {
    setSelectedTags(selectedTags.filter(t => t !== tag));
  };

  const addCustomTag = () => {
    if (customTag.trim()) {
      addTag(customTag.trim());
      setCustomTag("");
    }
  };

  const handleImageUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Show local preview immediately
    const previewUrl = URL.createObjectURL(file);
    setImagePreview(previewUrl);

    try {
      const result = await upload(file, {
        bucket: 'event-photos',
        contentType: 'event',
        maxWidth: 1200,
        maxHeight: 800,
        quality: 0.85,
        altText: `Event image`,
      });
      setUploadedImageUrl(result.url);
      setValue("image_url", result.url);
      toast.success("Image uploaded successfully!");
    } catch (err) {
      setImagePreview(seed?.image_url || null);
      setUploadedImageUrl(seed?.image_url || '');
      toast.error(err instanceof Error ? err.message : "Failed to upload image");
    }
  }, [upload, setValue, seed]);

  const handleRemoveImage = () => {
    setImagePreview(null);
    setUploadedImageUrl('');
    setValue("image_url", '');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const onSubmit = async (data: FormValues) => {
    try {
      const eventData = {
        ...data,
        // Required by the date field's own rule, so it is always set here.
        date: pickedDayToSubmissionDate(data.date as Date),
        tags: selectedTags,
        image_url: uploadedImageUrl || data.image_url || null,
      };

      if (isEditing && editEvent) {
        const { listing } = await updateEvent.mutateAsync({
          id: editEvent.id,
          ...eventData,
          status: 'pending',
          admin_notes: undefined,
        });
        if (listing === 'failed') {
          toast.warning(TAKEDOWN_FAILED, { duration: 12_000 });
        } else {
          toast.success(listing === 'hidden' ? SAVED_AND_HIDDEN : SAVED_NOT_LIVE);
        }
      } else {
        await submitEvent.mutateAsync(eventData);
        toast.success("Event submitted successfully!");
      }

      // Reset form
      reset(formValues());
      setSelectedTags([]);
      setCustomTag("");
      setImagePreview(null);
      setUploadedImageUrl('');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }

      onSuccess?.();
    } catch (error) {
      log.error('submit', 'Error submitting event', { data: error });
      if (error instanceof SubmissionNotEditableError) {
        toast.error(error.message);
      } else {
        toast.error("Failed to submit event. Please try again.");
      }
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
      <Alert>
        <Info className="h-4 w-4" />
        <AlertDescription>
          {isEditing
            ? "Update your event details below. If the event is live, saving takes it off the site until the changes are checked."
            : copyFrom
            ? `This starts a new submission from "${copyFrom.title}". Change what you need and submit it; the original stays as it was.`
            : organizerVenues.length > 0
            ? `You're the approved organizer for ${organizerVenues.join(", ")}. Events there publish once our automatic checks pass, usually within a few minutes. Events anywhere else go through normal review.`
            : `${SUBMISSION_REVIEW_COPY} We'll email you when it's approved or if we need more information.`}
        </AlertDescription>
      </Alert>

      {isSubmitted && formErrors.length > 0 && (
        <FormErrorSummary errors={formErrors} onFieldClick={focusField} focusOnError={false} />
      )}

      {/* Basic Information */}
      <Card>
        <CardContent className="pt-6">
          <fieldset className="border-0 p-0 m-0">
            <legend className="text-lg font-semibold mb-4">Basic Information</legend>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="md:col-span-2">
                <Label htmlFor="title">Event Title *</Label>
                <Input
                  id="title"
                  {...titleField}
                  placeholder="e.g., Summer Jazz in the Park"
                  maxLength={200}
                  aria-invalid={!!errors.title}
                  aria-describedby={errors.title ? "title-error" : undefined}
                />
                {errors.title && (
                  <p id="title-error" className="text-sm text-destructive mt-1" role="alert">{errors.title.message as string}</p>
                )}
              </div>

              <div className="md:col-span-2">
                <Label htmlFor="description">Description *</Label>
                <Textarea
                  id="description"
                  {...descriptionField}
                  placeholder="Tell people what your event is about, what to expect, who should attend..."
                  rows={5}
                  maxLength={5000}
                  aria-invalid={!!errors.description}
                  aria-describedby={errors.description ? "description-error" : undefined}
                />
                {errors.description && (
                  <p id="description-error" className="text-sm text-destructive mt-1" role="alert">{errors.description.message as string}</p>
                )}
              </div>

              <div>
                <Label htmlFor="category">Category *</Label>
                <Select value={category.value} onValueChange={category.onChange}>
                  <SelectTrigger
                    id="category"
                    ref={category.ref}
                    onBlur={category.onBlur}
                    aria-required="true"
                    aria-invalid={!!errors.category}
                    aria-describedby={errors.category ? "category-error" : undefined}
                  >
                    <SelectValue placeholder="Select a category" />
                  </SelectTrigger>
                  {/* The shared 24rem cap is taller than the room above or below
                      on a short window, which put the first options off screen. */}
                  <SelectContent className="max-h-[min(24rem,var(--radix-select-content-available-height))]">
                    {EVENT_CATEGORIES.map((label) => (
                      <SelectItem key={label} value={label}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.category && (
                  <p id="category-error" className="text-sm text-destructive mt-1" role="alert">{errors.category.message}</p>
                )}
              </div>

              <div>
                {/* aria-labelledby (label + button) so the chosen date stays in the name. */}
                <Label id="event-date-label">Event Date *</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      id="event-date"
                      ref={date.ref}
                      type="button"
                      aria-labelledby="event-date-label event-date"
                      aria-invalid={!!errors.date}
                      aria-describedby={errors.date ? "date-error" : undefined}
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !date.value && "text-muted-foreground"
                      )}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" aria-hidden="true" />
                      {date.value ? format(date.value, "PPP") : "Pick a date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0">
                    <Calendar
                      mode="single"
                      selected={date.value}
                      onSelect={date.onChange}
                      disabled={(day) => day < new Date(new Date().setHours(0, 0, 0, 0))}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
                {errors.date && (
                  <p id="date-error" className="text-sm text-destructive mt-1" role="alert">{errors.date.message}</p>
                )}
              </div>

              <div>
                <Label htmlFor="start_time">Start Time</Label>
                <Input
                  id="start_time"
                  type="time"
                  className="dark:[color-scheme:dark]"
                  {...register("start_time")}
                />
              </div>

              <div>
                <Label htmlFor="end_time">End Time</Label>
                <Input
                  id="end_time"
                  type="time"
                  className="dark:[color-scheme:dark]"
                  {...register("end_time")}
                />
              </div>
            </div>
          </fieldset>
        </CardContent>
      </Card>

      {/* Location Information */}
      <Card>
        <CardContent className="pt-6">
          <fieldset className="border-0 p-0 m-0">
            <legend className="text-lg font-semibold mb-4">Location Information</legend>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <Label htmlFor="venue">Venue Name *</Label>
                <Input
                  id="venue"
                  {...register("venue", { required: "Venue name is required", maxLength: { value: 200, message: "Venue must be 200 characters or less" } })}
                  placeholder="e.g., Downtown Des Moines Park"
                  maxLength={200}
                  aria-invalid={!!errors.venue}
                  aria-describedby={errors.venue ? "venue-error" : undefined}
                />
                {errors.venue && (
                  <p id="venue-error" className="text-sm text-destructive mt-1" role="alert">{errors.venue.message as string}</p>
                )}
              </div>

              <div>
                <Label htmlFor="location">City/Area</Label>
                <Input
                  id="location"
                  {...register("location", { maxLength: { value: 200, message: "Location must be 200 characters or less" } })}
                  placeholder="e.g., Des Moines, West Des Moines"
                  maxLength={200}
                />
              </div>

              <div className="md:col-span-2">
                <Label htmlFor="address">Full Address</Label>
                <Input
                  id="address"
                  {...register("address", { maxLength: { value: 500, message: "Address must be 500 characters or less" } })}
                  placeholder="123 Main St, Des Moines, IA 50309"
                  maxLength={500}
                  autoComplete="street-address"
                />
              </div>
            </div>
          </fieldset>
        </CardContent>
      </Card>

      {/* Event Image */}
      <Card>
        <CardContent className="pt-6">
          <h3 className="text-lg font-semibold mb-4">Event Image</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Upload an image for your event. Accepted formats: JPG, PNG, WebP (max 5MB).
          </p>

          {imagePreview ? (
            <div className="relative">
              <img
                src={imagePreview}
                alt="Event image preview"
                className="w-full h-48 object-cover rounded-lg border"
              />
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="absolute top-2 right-2"
                onClick={handleRemoveImage}
                disabled={isUploading}
              >
                <Trash2 className="h-4 w-4 mr-1" />
                Remove
              </Button>
              {isUploading && (
                <div className="absolute inset-0 bg-black/50 rounded-lg flex items-center justify-center">
                  <div className="text-center text-white">
                    <Loader2 className="h-8 w-8 animate-spin mx-auto mb-2" />
                    <p className="text-sm">
                      Uploading... {progress ? `${Math.round(progress.percentage)}%` : ''}
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div
              className="border-2 border-dashed rounded-lg p-8 text-center cursor-pointer hover:border-primary/50 hover:bg-muted/50 transition-colors"
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
              aria-label="Upload event image"
            >
              <ImageIcon className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
              <p className="text-sm font-medium mb-1">Click to upload an image</p>
              <p className="text-xs text-muted-foreground">JPG, PNG, or WebP up to 5MB</p>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/jpg,image/png,image/webp"
            className="hidden"
            onChange={handleImageUpload}
          />

          {uploadError && (
            <p className="text-sm text-destructive mt-2" role="alert">{uploadError}</p>
          )}

          {/* Fallback: paste URL */}
          <div className="mt-4">
            <Label htmlFor="image_url_manual" className="text-sm text-muted-foreground">
              Or paste an image URL
            </Label>
            <Input
              id="image_url_manual"
              type="url"
              {...register("image_url")}
              placeholder="https://example.com/your-event-image.jpg"
              onChange={(e) => {
                register("image_url").onChange(e);
                if (e.target.value && !uploadedImageUrl) {
                  setImagePreview(e.target.value);
                }
              }}
            />
          </div>
        </CardContent>
      </Card>

      {/* Additional Details */}
      <Card>
        <CardContent className="pt-6">
          <fieldset className="border-0 p-0 m-0">
            <legend className="text-lg font-semibold mb-4">Additional Details</legend>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <Label htmlFor="price">Price/Cost</Label>
                <Input
                  id="price"
                  {...register("price", { maxLength: { value: 100, message: "Price must be 100 characters or less" } })}
                  placeholder="e.g., Free, $10, $5-15"
                  maxLength={100}
                />
              </div>

              <div>
                <Label htmlFor="website_url">Event Website or Ticket Link</Label>
                <Input
                  id="website_url"
                  type="url"
                  {...register("website_url", { maxLength: { value: 2000, message: "URL must be 2000 characters or less" }, pattern: { value: /^https?:\/\/.+/i, message: "Please enter a valid URL starting with http:// or https://" } })}
                  placeholder="https://yourwebsite.com/tickets"
                  maxLength={2000}
                  autoComplete="url"
                />
              </div>

              <div>
                <Label htmlFor="contact_email">Contact Email</Label>
                <Input
                  id="contact_email"
                  type="email"
                  {...register("contact_email", { maxLength: { value: 254, message: "Email must be 254 characters or less" }, pattern: { value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: "Please enter a valid email address" } })}
                  placeholder="contact@yourevent.com"
                  maxLength={254}
                  autoComplete="email"
                />
              </div>

              <div>
                <Label htmlFor="contact_phone">Contact Phone</Label>
                <Input
                  id="contact_phone"
                  type="tel"
                  {...register("contact_phone", { maxLength: { value: 20, message: "Phone number must be 20 characters or less" }, pattern: { value: /^[0-9()+\-.\s]*$/, message: "Please enter a valid phone number" } })}
                  placeholder="Area code and number"
                  maxLength={20}
                  autoComplete="tel"
                />
              </div>
            </div>
          </fieldset>
        </CardContent>
      </Card>

      {/* Tags */}
      <Card>
        <CardContent className="pt-6">
          <fieldset className="border-0 p-0 m-0">
          <legend className="text-lg font-semibold mb-4">Tags</legend>
          <p className="text-sm text-muted-foreground mb-4">
            Add tags to help people find your event
          </p>

          {/* Popular Tags */}
          <div className="mb-4">
            <p id="popular-tags-label" className="text-sm font-medium mb-2">Popular Tags</p>
            <div role="group" aria-labelledby="popular-tags-label" className="flex flex-wrap gap-2">
              {POPULAR_TAGS.map((tag) => (
                <Button
                  key={tag}
                  type="button"
                  variant={selectedTags.includes(tag) ? "default" : "outline"}
                  size="sm"
                  aria-pressed={selectedTags.includes(tag)}
                  onClick={() => selectedTags.includes(tag) ? removeTag(tag) : addTag(tag)}
                >
                  {tag}
                </Button>
              ))}
            </div>
          </div>

          {/* Custom Tags */}
          <div className="mb-4">
            <Label htmlFor="custom_tag" className="text-sm font-medium mb-2 block">Add Custom Tag</Label>
            <div className="flex gap-2">
              <Input
                id="custom_tag"
                value={customTag}
                onChange={(e) => setCustomTag(e.target.value.slice(0, 50))}
                placeholder="Enter custom tag"
                maxLength={50}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomTag(); } }}
              />
              <Button type="button" onClick={addCustomTag} size="sm" aria-label="Add custom tag">
                <Plus className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>

          {/* Selected Tags */}
          {selectedTags.length > 0 && (
            <div>
              <p id="selected-tags-label" className="text-sm font-medium mb-2">Selected Tags</p>
              <div role="group" aria-labelledby="selected-tags-label" className="flex flex-wrap gap-2">
                {selectedTags.map((tag) => (
                  <Badge key={tag} variant="secondary" className="flex items-center gap-1">
                    {tag}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-auto p-0 w-4 h-4"
                      onClick={() => removeTag(tag)}
                      aria-label={`Remove tag ${tag}`}
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </Button>
                  </Badge>
                ))}
              </div>
            </div>
          )}
          </fieldset>
        </CardContent>
      </Card>

      {/* Submit Button */}
      <div className="flex justify-end">
        <Button
          type="submit"
          disabled={submitEvent.isPending || updateEvent.isPending || isUploading}
          className="w-full sm:w-auto"
          size="lg"
        >
          {(submitEvent.isPending || updateEvent.isPending)
            ? "Submitting..."
            : isUploading
              ? "Uploading image..."
              : isEditing
                ? "Save Changes & Resubmit"
                : "Submit Event for Review"}
        </Button>
      </div>
    </form>
  );
}
