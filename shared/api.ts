// What the API sends, shared by the server (which builds it) and the web app (which reads
// it). Types only: nothing here exists at run time.

export type Role = 'admin' | 'client';
export type Author = 'client' | 'team';
export type LinkStatus = 'active' | 'expired' | 'revoked';
export type PresenceState = 'online' | 'away' | 'offline';
// Why a browser is signed out: its link ended, its session ended, or it logged out.
export type SignedOutReason = 'expired' | 'revoked' | 'session' | 'logout';

// tax = taxes and duties (TRA); line = the shipping line's own charges.
export type ChargeKind = 'tax' | 'line';
export interface Charge {
  name: string;
  amount: number;
  currency: string;
  kind: ChargeKind;
}

// A daily rate (demurrage or storage), entered by SAS.
export interface Rate {
  amount: number;
  currency: string;
}

// One stage a shipment has reached: the day it entered (YYYY-MM-DD, typed by SAS or set
// when the stage was picked) and the free days that stage allows (null = no clock).
export interface StageEntry {
  stage: string;
  enteredOn: string | null;
  freeDays: number | null;
}

// A shipment's documents come in two kinds: bills of lading, and everything else.
export type DocKind = 'bl' | 'shipping';

// A file on a shipment, on feedback, or (chat: true) on a message.
export interface FileInfo {
  id: number;
  name: string;
  type: string;
  size: number;
  at: string;
  viewable: boolean;
  chat?: true;
  // Only on a shipment's own documents.
  kind?: DocKind;
}

// Review history from the original project-review app. Shipments no longer use it, but
// the snapshot still carries it.
export interface ReviewEvent {
  id: number;
  version: number;
  kind: 'decision' | 'submitted' | 'comment';
  author: Author;
  decision: 'approved' | 'changes' | 'rejected' | null;
  text: string;
  undone: boolean;
  at: string;
  thread?: number | null;
  threadLabel?: string | null;
  broadcast?: boolean;
  mine?: boolean;
  other?: boolean;
}

export interface Feedback {
  id: number;
  version: number;
  text: string;
  links: string[];
  at: string;
  files: FileInfo[];
  thread?: number;
  from?: string | null;
  mine?: true;
}

// One team change: who (an email, or "backup code"), what, and each changed field on its own line.
export interface ActivityEntry {
  id: number;
  by: string;
  action: string;
  detail: string;
  at: string;
  // Only in the project-wide log: the shipment it was about.
  item?: { no: number; title: string } | null;
}

// A shipment. site = shipping line, title = consignment number, info = status update.
export interface Item {
  no: number;
  site: string;
  title: string;
  info: string;
  stage: string;
  pct: number;
  startDate: string | null;
  finishDate: string | null;
  eta: string | null;
  charges: Charge[];
  // At the last stage, Port Exit: the truck that loaded the cargo, its container and tag.
  exitPlate: string | null;
  exitContainer: string | null;
  exitTag: string | null;
  // Where the cargo is now, as SAS typed it.
  location: string | null;
  // The bill of lading number, as on the carrier's B/L (what the carrier tracks it by).
  blNumber: string | null;
  // The voyage from Ship24, once live tracking has started.
  voyage: Voyage | null;
  // Team only: the live tracking behind the voyage.
  liveTrack?: LiveTrack;
  // The public tracking ID (10 hex digits; formatTrack in shared/track.ts shows it).
  trackCode: string;
  // Every stage reached, in order; the last is where the shipment is now.
  stageLog: StageEntry[];
  demurrageRate: Rate | null;
  storageRate: Rate | null;
  createdAt: string;
  updatedAt: string;
  unread: number;
  events: ReviewEvent[];
  files: FileInfo[];
  feedback: Feedback[];
  // Team only.
  feedbackUnread?: number;
  history?: ActivityEntry[];
}

export interface ChatMessage {
  id: number;
  author: Author;
  text: string;
  at: string;
  files: FileInfo[];
  // Team view: the send this copy belongs to, its client (null = everyone) and who sent it.
  batch?: string;
  thread?: number | null;
  threadLabel?: string | null;
  sentBy?: string | null;
  // Client view: a message to every client.
  broadcast?: boolean;
}

export interface Chat {
  messages: ChatMessage[];
  unread: number;
  // Team only: unread per client, and where each inbox clear ends (keys: link id or 'all').
  threadUnread?: Record<string, number>;
  clearThrough?: Record<string, number>;
  resetAvailable?: boolean;
}

// One person at a client, with their own code.
export interface ClientPerson {
  id: number;
  email: string;
  code: string;
  createdAt: string;
  lastUsedAt: string | null;
  // Whether they get shipment updates by email.
  notify: boolean;
}

export interface ClientLink {
  id: number;
  label: string;
  token: string;
  code: string;
  status: LinkStatus;
  createdAt: string;
  // Always set on a client link; older rows could have none.
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  people: ClientPerson[];
}

export interface TeamMember {
  email: string;
  addedBy: string | null;
  addedAt: string;
  // Whether they get free-days and due-date alerts by email.
  notify: boolean;
}

export interface LineInfo {
  id: number;
  name: string;
  count: number;
}

export interface DeletedItem {
  no: number;
  title: string;
  site: string;
  deletedAt: string;
  undoUntil: string;
}

// Everything one viewer may see. The optional fields are the team's alone.
export interface Fx {
  base: string;
  rates: Record<string, number>;
  // When the tracker fetched them, and when the rate service last updated them.
  fetchedAt: string;
  sourceUpdatedAt: string | null;
}

export interface Snapshot {
  role: Role;
  project: { title: string; updateLabel: string; sourceNote: string };
  sites: string[];
  stages: string[];
  currencies: string[];
  // Exchange rates against USD (1 USD = rates[code]), fetched every two days; null until the first fetch.
  fx: Fx | null;
  items: Item[];
  chat: Chat;
  mail?: boolean;
  activity?: ActivityEntry[];
  team?: TeamMember[];
  lines?: LineInfo[];
  links?: ClientLink[];
  deletedItems?: DeletedItem[];
  // Only on the answer to adding a team member.
  added?: { email: string; invited: boolean };
  // Only on the answer to a spreadsheet upload that was saved.
  import?: ImportResult;
}

// A spreadsheet upload: each row checked, then (once confirmed) saved.
export type ImportAction = 'add' | 'update' | 'same' | 'error';
export interface ImportRow {
  // The row number in the spreadsheet.
  row: number;
  title: string;
  action: ImportAction;
  // For an update: each changed field, "Field: before → after".
  changes: string[];
  error: string | null;
  // A shipping line this row adds to the list.
  newLine: string | null;
}
export interface ImportResult {
  rows: ImportRow[];
  imported?: { added: number; updated: number; skipped: number };
}

export interface SessionLink {
  token: string;
  label: string;
  expiresAt: string | null;
}

// GET /api/auth/session, and the answer to every sign-in.
// GET /api/track/:code, open to anyone holding the tracking ID. Progress only: never the
// charges, rates, free days, documents, messages or the Port Exit truck and container.
export interface Tracking {
  // The tracking ID; empty when the shipment was found by its consignment, B/L or container number.
  code: string;
  consignment: string;
  line: string;
  stages: string[];
  stage: string;
  // Each stage reached, in order, with the day it began when SAS recorded it.
  log: { stage: string; enteredOn: string | null }[];
  status: string;
  location: string | null;
  startDate: string | null;
  finishDate: string | null;
  eta: string | null;
  updatedAt: string;
  // The voyage from Ship24, once the team has started live tracking.
  voyage: Voyage | null;
}

// GET /api/track/:ref for a container or B/L number on no SAS shipment: the carrier's own
// results, looked up through Ship24 (server/ship24.ts). Nothing of SAS's is in it.
export interface CarrierTracking {
  kind: 'carrier';
  // The number as looked up: capitals, no spaces or dashes.
  number: string;
  voyage: Voyage;
}

// A port on the route, with its date: actual once it has happened, else the expected one.
export interface VoyagePort {
  name: string;
  country: string | null;
  date: string | null;
  actual: boolean;
}
// One container event from the carrier: gate in, loaded, departed, arrived, discharged...
export interface VoyageEvent {
  event: string;
  label: string;
  actual: boolean;
  place: string;
  vessel: string | null;
  at: string;
}
// Where the cargo is and where it is going, as the carrier last reported it through Ship24
// (server/ship24.ts). Ship24 gives no vessel, voyage number, position or route progress.
export interface Voyage {
  // NEW, INPROGRESS, BOOKED, LOADED, SAILING, ARRIVED, DISCHARGED or UNTRACKED.
  status: string;
  carrier: string | null;
  from: VoyagePort | null;
  to: VoyagePort | null;
  vessel: { name: string; imo: number | null } | null;
  voyageNo: string | null;
  // The ship's last known position, [longitude, latitude], while it is at sea.
  position: [number, number] | null;
  transshipments: number;
  progress: number | null;
  containers: { number: string; status: string }[];
  events: VoyageEvent[];
  checkedAt: string;
}
// Live tracking of one shipment, for the team: what is looked up with Ship24 and how it went.
export interface LiveTrack {
  // The numbers it can be looked up by: Ship24 is sent the container, else the B/L.
  by: { bl: string | null; container: string | null };
  // Ship24's code for the shipping line (maersk, zim); null when Ship24 does not list it and
  // has to recognise the number by itself.
  courier: string | null;
  // The last lookup's error, and when results were last looked up (null: never).
  error: string | null;
  checkedAt: string | null;
}

export interface Session {
  role: Role | null;
  email?: string | null;
  link?: SessionLink | null;
  ended?: SignedOutReason | null;
}

// A notice for the bell. The same for the team and every client: everyone sees every shipment.
export type NoticeKind = 'created' | 'due_soon' | 'finalized' | 'stage' | 'free_days' | 'change' | 'charges';
export interface Notice {
  id: number;
  kind: NoticeKind;
  // The shipment: its number, consignment and shipping line as they are now.
  no: number;
  title: string;
  site: string;
  text: string;
  at: string;
  read: boolean;
}
// GET /api/p/notifications: newest first, the last 100.
export interface Notices {
  items: Notice[];
  unread: number;
  // The newest notice this viewer's last "Mark all read" covered: newer ones are "New".
  through: number;
}

// Live stream payloads.
export interface PresencePayload {
  team: PresenceState;
  teamSeen: string | null;
  clients?: Record<string, PresenceState>;
}
export interface TypingPayload {
  from?: number;
  stop: boolean;
}

export interface ApiErrorBody {
  error: string;
  message?: string;
}
