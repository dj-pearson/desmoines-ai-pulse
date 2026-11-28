import { Link } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { SpriteIcon } from "@/components/ui/SpriteIcon";
import { useOtherLocations } from "@/hooks/useOtherLocations";

interface OtherLocationsProps {
  restaurant: { id: string; name: string };
}

/** Links to the restaurant's other listed locations; renders nothing when there are none. */
export function OtherLocations({ restaurant }: OtherLocationsProps) {
  const { locations } = useOtherLocations(restaurant);
  if (locations.length === 0) return null;

  return (
    <section aria-labelledby="other-locations-heading" data-other-locations="">
      <Separator className="my-8" />
      <h2 id="other-locations-heading" className="text-xl font-bold text-foreground mb-4 flex items-center gap-2">
        <SpriteIcon name="map-pin" className="h-5 w-5 text-[#2D1B69] dark:text-primary" />
        Other {restaurant.name} locations
      </h2>
      <ul className="space-y-2">
        {locations.map((l) => (
          <li key={l.id}>
            <Link
              to={`/restaurants/${l.slug || l.id}`}
              className="block rounded-lg border px-4 py-3 hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <span className="font-medium text-foreground">{l.location || l.city || l.name}</span>
              {l.closed && <span className="ml-2 text-sm text-muted-foreground">Permanently closed</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
