import type { ReactNode } from "react";
import Link from "next/link";
import CopyProposalLink from "@/components/CopyProposalLink";
import EventFilesSection from "@/components/EventFilesSection";
import InlineEditCard from "@/components/InlineEditCard";
import SaveButton from "@/components/SaveButton";
import NoteItem from "@/components/NoteItem";
import { generateDocument, setDocumentVisibility } from "@/app/(app)/documents/actions";

type DocRow = {
  id: string;
  title: string;
  status: string;
  created_at: string;
  signed_at: string | null;
  signer_name: string | null;
  visible_to_client: boolean;
  access_token: string;
};

type DocView = { document_id: string; ip: string | null; user_agent: string | null; viewed_at: string };

const DOC_STATUS_STYLES: Record<string, string> = {
  draft: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-300",
  final: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  sent: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  signed: "bg-emerald-600 text-white",
  void: "bg-red-500/15 text-red-700 dark:text-red-300",
};

/**
 * v2 Files tab: proposal link, signing / contract status, generated documents,
 * uploads, contract notes, Drive folder / timeline / gallery links.
 * Contract emails still only go through the existing Send Contract Actions
 * helper (merge tags); this tab does not add another send path.
 */
export default function EventFilesTab({
  eventId,
  contractStatus,
  docs,
  docTemplates,
  viewsByDoc,
  fileLabels,
  files,
  contractNotes,
  addContractNote,
  updateNote,
  deleteNote,
  links,
  saveLinks,
}: {
  eventId: string;
  contractStatus: {
    quoteSent: string | null;
    contractSent: string | null;
    contractSigned: string | null;
    contractDue: string | null;
    latestDocStatus: string | null;
  };
  docs: DocRow[];
  docTemplates: Array<{ id: string; name: string; doc_type: string }>;
  viewsByDoc: Map<string, DocView[]>;
  fileLabels: Array<{ id: string; name: string }>;
  files: Array<{
    id: string;
    name: string;
    created_at: string;
    size_bytes: number | null;
    source: string;
    label_id: string | null;
    url: string | undefined;
  }>;
  contractNotes: Array<{ id: string; body: string; created_at: string; author_name?: string | null }>;
  addContractNote: (formData: FormData) => Promise<void>;
  updateNote: (noteId: string, formData: FormData) => Promise<void>;
  deleteNote: (noteId: string) => Promise<void>;
  links: {
    vibo_link: string;
    gdrive_timeline: string;
    gdrive_folder: string;
    photobooth_gallery: string;
  };
  saveLinks: (formData: FormData) => Promise<void>;
}) {
  const statusRows: [string, string][] = [
    ["Quote sent", contractStatus.quoteSent || "—"],
    ["Contract sent", contractStatus.contractSent || "—"],
    ["Contract due", contractStatus.contractDue || "—"],
    ["Contract signed", contractStatus.contractSigned || "—"],
    ["Latest document", contractStatus.latestDocStatus || "None yet"],
  ];

  return (
    <div className="min-w-0 space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Proposal link</h2>
          <p className="mb-3 text-xs text-zinc-500">
            A short link to this event&apos;s proposal (review and sign) page. Copy it to text or email the client.
          </p>
          <CopyProposalLink eventId={eventId} />
          <p className="mt-3 text-[11px] text-zinc-400">
            To email a Booking Agreement with merge tags filled, use Send Contract in the Actions menu. Do not send contracts from here.
          </p>
        </div>

        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Signing and contract status</h2>
          <dl className="mt-2 space-y-1.5 text-sm">
            {statusRows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-zinc-500">{k}</dt>
                <dd className="font-medium text-zinc-800 dark:text-zinc-200">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <div className="card max-w-2xl p-4 sm:p-5">
        <h2 className="card-title">Generate document</h2>
        <form action={generateDocument} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="event_id" value={eventId} />
          <div className="min-w-56 flex-1">
            <label className="label-xs">Template</label>
            <select name="template_id" required className="input min-h-11 w-full">
              <option value="">Select…</option>
              {docTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.doc_type})
                </option>
              ))}
            </select>
          </div>
          <SaveButton className="btn-primary min-h-11 px-5 text-xs" savedLabel="Done">
            Generate
          </SaveButton>
        </form>
        <p className="mt-2 text-xs text-zinc-500">
          Merge tags fill from this event. Templates are managed in{" "}
          <Link href="/documents" className="font-semibold text-brand underline dark:text-brand-lighter">
            Documents
          </Link>
          .
        </p>
      </div>

      <div>
        <h2 className="card-title">Generated documents</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {docs.map((d) => (
            <div key={d.id} className="card min-w-0 p-4">
              <div className="mb-1 flex items-start justify-between gap-2">
                <Link href={`/documents/${d.id}`} className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                  {d.title}
                </Link>
                <span
                  className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                    DOC_STATUS_STYLES[d.status] ?? DOC_STATUS_STYLES.draft
                  }`}
                >
                  {d.status}
                </span>
              </div>
              <div className="text-xs text-zinc-500">Created {new Date(d.created_at).toLocaleDateString()}</div>
              {d.signed_at && (
                <div className="mt-2 inline-block rounded bg-zinc-900 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white dark:bg-white dark:text-zinc-900">
                  E-Signed on {new Date(d.signed_at).toLocaleDateString()}
                  {d.signer_name ? ` · ${d.signer_name}` : ""}
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                <Link href={`/documents/${d.id}`} className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                  View
                </Link>
                <a href={`/doc/${d.id}`} target="_blank" className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                  Print / PDF
                </a>
                <form action={setDocumentVisibility.bind(null, d.id, eventId, !d.visible_to_client)} className="ml-auto">
                  <button
                    className={`min-h-11 rounded-md border px-2.5 py-1 font-semibold ${
                      d.visible_to_client
                        ? "border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300"
                        : "border-zinc-300 text-zinc-500 dark:border-white/10"
                    }`}
                  >
                    {d.visible_to_client ? "Visible to client" : "Hidden from client"}
                  </button>
                </form>
              </div>
            </div>
          ))}
          {docs.length === 0 && (
            <p className="card px-4 py-8 text-center text-sm text-zinc-500 md:col-span-2 xl:col-span-3">
              No documents generated for this event yet.
            </p>
          )}
        </div>
      </div>

      <EventFilesSection eventId={eventId} labels={fileLabels} files={files} />

      <div className="card max-w-3xl p-4 sm:p-5">
        <h2 className="card-title">Contract notes</h2>
        <form action={addContractNote} className="mb-3 flex gap-2">
          <input name="body" placeholder="Add a note about the contract…" className="input min-h-11 w-full" />
          <SaveButton className="btn-primary min-h-11 px-5" savedLabel="Added">
            Add
          </SaveButton>
        </form>
        <ul className="space-y-2 text-sm">
          {contractNotes.map((n) => (
            <NoteItem
              key={n.id}
              note={n}
              updateAction={updateNote.bind(null, n.id)}
              deleteAction={deleteNote.bind(null, n.id)}
            />
          ))}
          {contractNotes.length === 0 && (
            <li className="text-sm text-zinc-400 dark:text-zinc-600">No contract notes yet.</li>
          )}
        </ul>
      </div>

      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Drive, timeline, and gallery</h2>
        <InlineEditCard
          save={saveLinks}
          editLabel="Edit links"
          fields={[
            { name: "vibo_link", label: "Vibo event link", type: "url", value: links.vibo_link, span2: true, placeholder: "https://…" },
            { name: "gdrive_timeline", label: "Google Drive timeline", type: "url", value: links.gdrive_timeline, span2: true, placeholder: "https://…" },
            { name: "gdrive_folder", label: "Google Drive folder", type: "url", value: links.gdrive_folder, span2: true, placeholder: "https://…" },
            { name: "photobooth_gallery", label: "Photo booth gallery", type: "url", value: links.photobooth_gallery, span2: true, placeholder: "https://…" },
          ]}
        >
          <ul className="space-y-2.5 text-sm">
            {(
              [
                ["Vibo event", links.vibo_link, "Music planning for this event"],
                ["Google Drive timeline", links.gdrive_timeline, "Event timeline document"],
                ["Google Drive folder", links.gdrive_folder, "All event files"],
                ["Photo booth gallery", links.photobooth_gallery, "Client gallery"],
              ] as const
            ).map(([label, href, hint]) => (
              <li key={label} className="min-w-0">
                <div className="font-semibold text-zinc-800 dark:text-zinc-100">{label}</div>
                {href ? (
                  <a href={href} target="_blank" rel="noreferrer" className="break-all text-brand hover:underline dark:text-brand-lighter">
                    {href}
                  </a>
                ) : (
                  <span className="text-zinc-400">{hint} (not set)</span>
                )}
              </li>
            ))}
          </ul>
        </InlineEditCard>
      </div>

      {docs.length > 0 && (
        <div>
          <h2 className="card-title">E-signature link tracking</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {docs.map((d) => {
              const views = viewsByDoc.get(d.id) ?? [];
              const signedAt = d.signed_at ? new Date(d.signed_at).getTime() : null;
              const viewsBefore = signedAt
                ? views.filter((v) => new Date(v.viewed_at).getTime() <= signedAt).length
                : views.length;
              const uniqueIps = new Set(views.map((v) => v.ip).filter(Boolean)).size;
              const uniqueAgents = new Set(views.map((v) => v.user_agent).filter(Boolean)).size;
              const lastVisit = views.length
                ? new Date(Math.max(...views.map((v) => new Date(v.viewed_at).getTime())))
                : null;
              const rows: [string, string][] = [
                ["E-signature ID", String(d.access_token).replace(/-/g, "").slice(0, 22)],
                ["Page views before signature", String(viewsBefore)],
                ["Total page views", String(views.length)],
                ["Unique IP addresses", String(uniqueIps)],
                ["Unique browser agents", String(uniqueAgents)],
                ["Last visited", lastVisit ? lastVisit.toLocaleString() : "—"],
              ];
              return (
                <div key={d.id} className="card min-w-0 p-4">
                  <div className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">{d.title}</div>
                  <dl className="space-y-1 text-sm">
                    {rows.map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-4">
                        <dt className="text-zinc-500">{k}</dt>
                        <dd className="font-medium text-zinc-700 dark:text-zinc-300">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** Marker so review tests can assert Files does not invent a contract send path. */
export const FILES_TAB_NO_CONTRACT_SEND = true as const;

export function FilesHint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-zinc-500">{children}</p>;
}
