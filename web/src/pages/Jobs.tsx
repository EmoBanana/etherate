import { Link } from "react-router";
import { useJobs } from "../api/hooks";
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
                <Link to={`/jobs/${j.id}`} className="group grid grid-cols-[1fr] items-start gap-x-6 px-1 py-4 hover:bg-desk-2/60 sm:grid-cols-[1fr_auto]">
                  <span className="min-w-0">
                    <span className="line-clamp-2 font-medium group-hover:underline group-hover:decoration-1 group-hover:underline-offset-3">{j.goal}</span>
                    <span className="mt-0.5 block text-micro text-ink-2">
                      <code>{j.id}</code>, created <Ago iso={j.createdAt} />
                    </span>
                  </span>
                  <span className="mt-2 sm:mt-0.5">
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
