// What the API sends, shared by the server (which builds it) and the web app (which reads
// it). Types only: nothing here exists at run time.

export type Role = 'admin' | 'client';
export type Author = 'client' | 'team';
export type LinkStatus = 'active' | 'expired' | 'revoked';
export type PresenceState = 'online' | 'away' | 'offline';
// Why a browser is signed out: its link ended, its session ended, or it logged out.
export type SignedOutReason = 'expired' | 'revoked' | 'session' | 'logout';

export interface Charge {
  name: string;
  amount: number;
  currency: string;
}

// A file on a shipment, on feedback, or (chat: true) on a message.
export interface FileInfo {
  id: number;
  name: string;
  type: string;
  size: number;
  at: string;
  viewable: boolean;
  chat?: true;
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
export interface Snapshot {
  role: Role;
  project: { title: string; updateLabel: string; sourceNote: string };
  sites: string[];
  stages: string[];
  currencies: string[];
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
}

export interface SessionLink {
  token: string;
  label: string;
  expiresAt: string | null;
}

// GET /api/auth/session, and the answer to every sign-in.
export interface Session {
  role: Role | null;
  email?: string | null;
  link?: SessionLink | null;
  ended?: SignedOutReason | null;
}

// A notice for the bell. The same for the team and every client: everyone sees every shipment.
export type NoticeKind = 'created' | 'due_soon' | 'finalized';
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
