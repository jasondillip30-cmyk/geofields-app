// Wave 2 item 3: historical drilling summaries. Shared types.
/** The editable review-sheet row (all text; numbers are validated by the plan, not here). */
export type DrillRow = {
  row: string;
  source: string;
  date: string;
  project: string;
  client: string;
  rig: string;
  hole: string;
  plod: string;
  fromM: string;
  toM: string;
  metres: string;
  hours: string;
  packMove: string;
  area: string;
  action: string;
  status: string;
  notes: string;
};
export type DrillSheet = { company: string; rows: DrillRow[] };

export type Existing = {
  projects: Array<{ id: string; name: string; clientId: string; clientName: string }>;
  rigs: Array<{ id: string; rigCode: string }>;
  /** `${projectId}\u0000${naturalKey}` of every summary already stored. */
  keys: Set<string>;
  /** Every stored summary, for the dec4 §3 replace match (company + project + date + hole). Numbers as fixed 2-decimal strings. */
  stored: StoredSummary[];
};
export type StoredSummary = {
  id: string; projectId: string; isoDate: string; holeNumber: string | null; plodRef: string | null; areaLocation: string | null; rigId: string | null;
  fromMeter: string | null; toMeter: string | null; metres: string | null; workHours: string | null; packMoveSet: string | null; naturalKey: string;
};
