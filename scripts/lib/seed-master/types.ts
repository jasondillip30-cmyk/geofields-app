// Wave 2 master-data seed: shared types.
export type Existing = {
  clients: Array<{ id: string; name: string }>;
  projects: Array<{ id: string; name: string; clientId: string; location?: string; startDate?: Date; endDate?: Date | null }>;
};

export type CandidateType = "client" | "project";

/** A distinct normalised name found in the workbooks (before it gets a row id on the review sheet). */
export type Candidate = {
  type: CandidateType;
  /** Display name: the most common spelling after normalisation. */
  name: string;
  key: string;
  /** Other spellings that normalised to the same key (case differences only). */
  variants: string[];
  /** `<file id>:<sheet name>` (file id = first 8 hex of the file's sha256), never a file name. */
  sources: string[];
  /** Where the name came from: title:Company, title:Job, title:Location, column:PROJECT, sheet-name. */
  kinds: string[];
  /** Weak candidates (sheet names, Job No, Area or Location) start as "needs-name" for the Admin. */
  weak: boolean;
  /** Projects only: a location taken from the same sheet's title block. */
  location?: string;
  /** Projects only: the key of the one client named in the same sheet's title block. */
  clientKey?: string;
  clientConflict?: boolean;
};

export type SheetRow = {
  row: string;
  type: string;
  suggestedName: string;
  finalName: string;
  action: string;
  client: string;
  location: string;
  startDate: string;
  endDate: string;
  status: string;
  sources: string;
  notes: string;
};

export type ParsedSheet = { company: string; rows: SheetRow[] };
