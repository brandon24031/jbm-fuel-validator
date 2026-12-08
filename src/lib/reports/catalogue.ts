/** The exportable reports (Excel). Shared by the Reports page and the download route. */
export const REPORT_KINDS = ["full", "gaps", "invoices", "split", "subcontractors", "vehicles"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORTS: Record<ReportKind, { title: string; file: string; sheets: string }> = {
  full: { title: "Full comparison", file: "fuel-comparison", sheets: "Every sheet below in one workbook" },
  gaps: { title: "Gaps and checks", file: "fuel-gaps", sheets: "Gaps · checks · invoice gaps · exceptions" },
  invoices: { title: "Invoice reconciliation", file: "invoice-reconciliation", sheets: "By site · invoices · invoice groups · exceptions" },
  split: { title: "Fuel split", file: "fuel-split", sheets: "By category · by site · every transaction" },
  subcontractors: { title: "Subcontractor fuel", file: "subcontractor-fuel", sheets: "Per subcontractor · every fill · orders" },
  vehicles: { title: "Vehicles", file: "vehicle-fuel", sheets: "Per vehicle · every line · checks" },
};

export const isReportKind = (s: string): s is ReportKind => (REPORT_KINDS as readonly string[]).includes(s);
