// The line RAI reads on the tracker and in emails: the consignment, the stage it is in and
// where the cargo is, e.g. "CONT-01-43-21-19 is currently in stage 7 document submission
// port Dar-Es-Salaam." The place is as SAS typed it.
export function whereNow(title: string, stages: readonly string[], stage: string, location: string | null | undefined): string {
  const n = stages.indexOf(stage) + 1;
  const place = (location || '').trim();
  return `${title} is currently in stage ${n} ${stage.toLowerCase()}${place ? ` ${place}` : ''}.`;
}
