import { Link, useLocation, useParams } from "react-router";
import { useConfig, useJobStream } from "../api/hooks";
import type { JobView } from "../api/types";
import { Ago, CopyLink, Loading, Problem, StatusBadge, statusLabel } from "../components/ui";
import { cx } from "../lib/format";
import { useTitle } from "../lib/useTitle";
import { CardScreen } from "./job/CardScreen";
import { Done } from "./job/Done";
import { Planning } from "./job/Planning";
import { Running } from "./job/Running";

/** Keyed by id, so "Plan again" starts the next job's page fresh instead of showing the last one. */
export function JobPage() {
  const { id = "" } = useParams();
  return <Job key={id} id={id} />;
}

function Job({ id }: { id: string }) {
  const location = useLocation();
  const initial = (location.state as { job?: JobView } | null)?.job;
  const { job, error, setJob } = useJobStream(id, initial);
  const { data: config } = useConfig();
  // The tab says where the job stands, so a background tab shows when the card is ready.
  useTitle(job ? `${statusLabel(job.status)}: ${job.goal.length > 48 ? `${job.goal.slice(0, 47).trimEnd()}…` : job.goal}` : "Job");

  if (!job) {
    if (error) {
      return (
        <div className="mx-auto max-w-3xl space-y-4">
          <Problem>{error.message}</Problem>
          <Link to="/" className="btn btn-quiet text-small">
            Start a new job
          </Link>
        </div>
      );
    }
    return <Loading>Loading job {id}</Loading>;
  }

  // Planning and the card sit in one centred column; the run and its outcome use the full width.
  const narrow = job.status === "planning" || job.status === "checking" || job.status === "awaiting_signature";

  return (
    <div>
      <div className={cx("mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-ink-2", narrow && "mx-auto max-w-3xl")}>
        <Link to="/jobs" className="link">
          Jobs
        </Link>
        <span aria-hidden>/</span>
        <code className="text-ink">{job.id}</code>
        <StatusBadge status={job.status} />
        <span>
          created <Ago iso={job.createdAt} />
        </span>
        <CopyLink className="ml-auto" />
      </div>

      {error ? (
        <div className={cx("mb-6", narrow && "mx-auto max-w-3xl")}>
          <Problem>{error.message} The page will catch up when the API answers again.</Problem>
        </div>
      ) : null}

      {job.status === "planning" || job.status === "checking" ? (
        <Planning job={job} config={config} onJob={setJob} />
      ) : job.status === "awaiting_signature" ? (
        <CardScreen key={job.plan?.hash} job={job} onJob={setJob} />
      ) : job.status === "running" ? (
        <Running job={job} onJob={setJob} />
      ) : (
        <Done job={job} />
      )}
    </div>
  );
}
