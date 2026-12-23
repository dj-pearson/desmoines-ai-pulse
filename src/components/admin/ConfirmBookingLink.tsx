interface ConfirmBookingLinkProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** An admin vouching for a booking link whose host checkReservationLink does not know. */
export function ConfirmBookingLink({ checked, onChange }: ConfirmBookingLinkProps) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" className="h-4 w-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      I opened this link and it books a table at this restaurant
    </label>
  );
}
