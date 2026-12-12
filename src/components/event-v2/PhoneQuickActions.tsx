import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPhone, faCommentSms, faLocationDot } from "@fortawesome/free-solid-svg-icons";

/** Mobile quick actions under the event title (Phase 9 phone pass). */
export default function PhoneQuickActions({
  phone,
  directionsUrl,
  className = "mt-2 flex flex-wrap gap-2 md:hidden",
}: {
  phone: string | null;
  directionsUrl: string | null;
  className?: string;
}) {
  const telHref = phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : null;
  const smsHref = phone ? `sms:${phone.replace(/[^\d+]/g, "")}` : null;
  if (!telHref && !smsHref && !directionsUrl) return null;
  return (
    <div className={className}>
      {telHref && (
        <a href={telHref} className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 text-sm">
          <FontAwesomeIcon icon={faPhone} className="size-3.5" /> Call
        </a>
      )}
      {smsHref && (
        <a href={smsHref} className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 text-sm">
          <FontAwesomeIcon icon={faCommentSms} className="size-3.5" /> Text
        </a>
      )}
      {directionsUrl && (
        <a
          href={directionsUrl}
          target="_blank"
          rel="noreferrer"
          className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 text-sm"
        >
          <FontAwesomeIcon icon={faLocationDot} className="size-3.5" /> Directions
        </a>
      )}
    </div>
  );
}
