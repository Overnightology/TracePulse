import * as Tooltip from "@radix-ui/react-tooltip";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { AppShell } from "./app/AppShell";
import { AnalysesPage } from "./features/analyses/AnalysesPage";
import { ModelSettingsPage } from "./features/settings/ModelSettingsPage";
import { NewAnalysisPage } from "./features/new-analysis/NewAnalysisPage";
import { ResultsPage } from "./features/results/ResultsPage";
import { ErrorBoundary } from "./app/ErrorBoundary";
import { ReportPage } from "./features/report/ReportPage";
import { ManualPage } from "./features/manual/ManualPage";
import { useSite } from "./lib/publicSite";

/**
 * A fresh form for each analysis or example it is filled from, and a blank one when it is not.
 * An example is keyed by the navigation too, so loading the one already on the page fills it again.
 */
export function NewAnalysisRoute() {
  const [params] = useSearchParams();
  const location = useLocation();
  const example = params.get("example");
  return <NewAnalysisPage key={`${params.get("from") ?? ""}|${example ? `${example}|${location.key}` : ""}`} />;
}

/** The History, except on a public server, which keeps none and sends the address to New analysis. */
function HistoryRoute() {
  return useSite().public ? <Navigate to="/" replace /> : <AnalysesPage />;
}

/** Every page, under whichever router the caller provides. */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<NewAnalysisRoute />} />
        <Route path="new" element={<NewAnalysisRoute />} />
        <Route path="history" element={<HistoryRoute />} />
        <Route path="analyses/:id" element={<ResultsPage />} />
        <Route path="settings/model" element={<ModelSettingsPage />} />
        <Route path="manual" element={<ManualPage />} />
        {/* ROUTES: later tasks add their <Route> lines directly above this comment */}
      </Route>
      {/* Printable report, without the app's sidebar */}
      <Route path="analyses/:id/report" element={<ReportPage />} />
    </Routes>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <Tooltip.Provider delayDuration={150}>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <AppRoutes />
        </BrowserRouter>
      </Tooltip.Provider>
    </ErrorBoundary>
  );
}
