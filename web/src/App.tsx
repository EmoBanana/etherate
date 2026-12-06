import { Link, Route, Routes, useLocation } from "react-router";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout } from "./components/Layout";
import { useTitle } from "./lib/useTitle";
import { Dashboard } from "./pages/Dashboard";
import { JobPage } from "./pages/JobPage";
import { Jobs } from "./pages/Jobs";
import { NewJob } from "./pages/NewJob";
import { Sellers } from "./pages/Sellers";
import { Status } from "./pages/Status";
import { Treasury } from "./pages/Treasury";

export function App() {
  const { pathname } = useLocation();
  return (
    <Layout>
      <ErrorBoundary resetKey={pathname}>
        <Routes>
          <Route path="/" element={<NewJob />} />
          <Route path="/jobs" element={<Jobs />} />
          <Route path="/jobs/:id" element={<JobPage />} />
          <Route path="/sellers" element={<Sellers />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/treasury" element={<Treasury />} />
          <Route path="/status" element={<Status />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </ErrorBoundary>
    </Layout>
  );
}

function NotFound() {
  useTitle("Not found");
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-h1">Nothing here</h1>
      <p className="mt-2 text-ink-2">That page doesn't exist.</p>
      <Link to="/" className="btn btn-quiet mt-4 text-small">
        Start a new job
      </Link>
    </div>
  );
}
