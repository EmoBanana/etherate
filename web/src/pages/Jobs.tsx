import { Link } from "react-router";
import { useJobs } from "../api/hooks";
import { Seal } from "../components/Seal";
import { Ago, Loading, Problem, StatusBadge } from "../components/ui";
import { useTitle } from "../lib/useTitle";

export function Jobs() {
  useTitle("Jobs");
  const { data: jobs, error, isPending } = useJobs();

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-h1">Jobs</h1>
        <Link to="/" className="btn btn-primary text-small">
          New job
        </Link>
      </div>

      <div className="mt-6">
        {isPending ? (
          <Loading>Loading jobs</Loading>
        ) : error ? (
          <Problem>{error.message}</Problem>
        ) : !jobs?.length ? (
          <div className="border-t border-rule pt-6">
            <p className="text-line">No jobs yet.</p>
            <p className="mt-1 text-ink-2">Describe what your agent should do, and it plans the job for you to sign once.</p>
            <Link to="/" className="btn btn-quiet mt-4 text-small">
              Start a job
            </Link>
          </div>
        ) : (
          <ul className="divide-y divide-rule border-y border-rule">
            {jobs.map((j) => (
              <li key={j.id}>
                <Link to={`/jobs/${j.id}`} className="group grid grid-cols-[2.25rem_1fr] items-start gap-x-4 px-1 py-3.5 hover:bg-paper/60 sm:grid-cols-[2.25rem_1fr_auto]">
                  {j.plan ? (
                    <Seal seed={j.plan.hash} size={36} mini label={`Seal of plan ${j.plan.hash}`} />
                  ) : (
                    <span className="block size-9 rounded-full border border-dashed border-rule" aria-hidden />
                  )}
                  <span className="min-w-0">
                    <span className="line-clamp-2 font-bold group-hover:underline group-hover:decoration-1 group-hover:underline-offset-3">{j.goal}</span>
                    <span className="mt-0.5 block text-micro text-ink-2">
                      <code>{j.id}</code>, created <Ago iso={j.createdAt} />
                    </span>
                  </span>
                  <span className="col-start-2 mt-2 sm:col-start-auto sm:mt-0.5">
                    <StatusBadge status={j.status} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
