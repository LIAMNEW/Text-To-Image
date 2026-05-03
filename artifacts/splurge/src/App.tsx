import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { useLocation } from "wouter";
import Threshold from "./pages/Threshold";
import Calibration from "./pages/Calibration";
import Stack from "./pages/Stack";
import Spend from "./pages/Spend";
import Receipt from "./pages/Receipt";
import Concierge from "./pages/Concierge";
import Discounts from "./pages/Discounts";
// /r/:slug is server-rendered by the api-server (see artifacts/api-server/src/routes/receipts.ts)
// so social crawlers receive per-slug og:* meta. The SPA never sees that route.

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

function PageShell() {
  const [location] = useLocation();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={location}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -8 }}
        transition={{ duration: 0.6, ease: [0.32, 0.72, 0, 1] }}
        className="min-h-full"
      >
        <Switch>
          <Route path="/" component={Threshold} />
          <Route path="/calibration" component={Calibration} />
          <Route path="/stack" component={Stack} />
          <Route path="/spend" component={Spend} />
          <Route path="/receipt" component={Receipt} />
          <Route path="/concierge" component={Concierge} />
          <Route path="/discounts" component={Discounts} />
          <Route component={Threshold} />
        </Switch>
      </motion.div>
    </AnimatePresence>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <PageShell />
      </WouterRouter>
    </QueryClientProvider>
  );
}

export default App;
