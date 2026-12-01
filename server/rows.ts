// Rows as SQLite hands them back, one type per table (snake_case, as stored). Types only.
// node:sqlite types every row as a loose record, so queries cast to these; they are
// `type` aliases, not interfaces, because only aliases convert from that record.
import type { Author, NoticeKind, Role } from '../shared/api.ts';

export type ProjectRow = {
  id: number;
  title: string;
  update_label: string;
  source_note: string;
  team_seen_at: string | null;
  admin_code: string | null;
  admin_email: string | null;
};

export type LinkRow = {
  id: number;
  project_id: number;
  role: Role;
  token: string;
  active: number;
  label: string;
  code: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
};

export type PersonRow = {
  id: number;
  link_id: number;
  email: string;
  code: string;
  created_at: string;
  last_used_at: string | null;
  notify: number;
};

// A session joined to its link (all link columns are NULL for a team session).
export type SessionRow = {
  id: number;
  token_hash: string;
  role: Role;
  project_id: number;
  link_id: number | null;
  email: string | null;
  person_id: number | null;
  created_at: string;
  last_seen_at: string;
  ended_at: string | null;
  link_token: string | null;
  link_label: string | null;
  active: number | null;
  expires_at: string | null;
};

export type ItemRow = {
  id: number;
  project_id: number;
  no: number;
  site: string;
  title: string;
  info: string;
  stage: string;
  pct: number;
  start_date: string | null;
  finish_date: string | null;
  eta: string | null;
  charges: string;
  exit_plate: string | null;
  exit_container: string | null;
  exit_tag: string | null;
  location: string | null;
  track_code: string | null;
  bl_number: string | null;
  // Live tracking (server/ship24.ts): the voyage last looked up with Ship24 (JSON), when, and
  // the last error. sg_id was ShipsGo's, no longer used.
  sg_id: number | null;
  sg_voyage: string | null;
  sg_checked_at: string | null;
  sg_error: string | null;
  demurrage_rate: number | null;
  demurrage_currency: string | null;
  storage_rate: number | null;
  storage_currency: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

// An event with its item's number and its thread's label.
export type EventRow = {
  id: number;
  item_id: number;
  version: number;
  kind: 'comment' | 'decision' | 'submitted';
  author: Author;
  decision: 'approved' | 'changes' | 'rejected' | null;
  text: string;
  undone: number;
  created_at: string;
  link_id: number | null;
  no: number;
  link_label: string | null;
};

export type FeedbackRow = {
  id: number;
  item_id: number;
  link_id: number;
  version: number;
  text: string;
  links: string;
  created_at: string;
  no: number;
  link_label: string | null;
};

export type FileRow = {
  id: number;
  item_id: number;
  feedback_id: number | null;
  name: string;
  type: string;
  size: number;
  stored: string;
  kind: string | null;
  created_at: string;
};

export type MessageRow = {
  id: number;
  project_id: number;
  link_id: number | null;
  author: Author;
  text: string;
  batch: string;
  sent_by: string | null;
  created_at: string;
  link_label: string | null;
};

export type MessageFileRow = {
  id: number;
  project_id: number;
  batch: string | null;
  staged_by: string | null;
  name: string;
  type: string;
  size: number;
  stored: string;
  created_at: string;
};

// A notice joined to its shipment.
export type NotificationRow = {
  id: number;
  project_id: number;
  item_id: number;
  kind: NoticeKind;
  text: string;
  created_at: string;
  actor: string | null;
  state: string | null;
  // From the shipment, when read with it.
  stage?: string;
  location?: string | null;
  no: number;
  title: string;
  site: string;
};

export type ActivityRow = {
  id: number;
  project_id: number;
  item_id: number | null;
  actor: string;
  action: string;
  detail: string;
  before_state: string | null;
  created_at: string;
};
