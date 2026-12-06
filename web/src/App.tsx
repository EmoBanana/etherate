import { Link, Route, Routes } from "react-router";
import { Layout } from "./components/Layout";
import { JobPage } from "./pages/JobPage";
import { NewJob } from "./pages/NewJob";

export function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<NewJob />} />
        <Route path="/jobs/:id" element={<JobPage />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Layout>
  );
}

function NotFound() {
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
