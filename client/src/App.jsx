import { Loader2 } from "lucide-react";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import Layout from "./components/layout/Layout.jsx";
import { useAuth } from "./lib/auth.jsx";
import LoginPage from "./pages/Login.jsx";

const Dashboard = lazy(() => import("./pages/Dashboard.jsx"));
const Products = lazy(() => import("./pages/Products.jsx"));
const ProductForm = lazy(() => import("./pages/ProductForm.jsx"));
const ProductAddFromSigma = lazy(() => import("./pages/ProductAddFromSigma.jsx"));
const Categories = lazy(() => import("./pages/Categories.jsx"));
const Orders = lazy(() => import("./pages/Orders.jsx"));
const OrderDetail = lazy(() => import("./pages/OrderDetail.jsx"));
const NewOrder = lazy(() => import("./pages/NewOrder.jsx"));
const Invoice = lazy(() => import("./pages/Invoice.jsx"));
const OfflineInvoice = lazy(() => import("./pages/OfflineInvoice.jsx"));
const Customers = lazy(() => import("./pages/Customers.jsx"));
const CustomerDetail = lazy(() => import("./pages/CustomerDetail.jsx"));
const SigmaCustomerDetail = lazy(() => import("./pages/SigmaCustomerDetail.jsx"));
const Inventory = lazy(() => import("./pages/Inventory.jsx"));
const Analytics = lazy(() => import("./pages/Analytics.jsx"));
const Coupons = lazy(() => import("./pages/Coupons.jsx"));
const Banners = lazy(() => import("./pages/Banners.jsx"));
const Reviews = lazy(() => import("./pages/Reviews.jsx"));
const Reports = lazy(() => import("./pages/Reports.jsx"));
const Settings = lazy(() => import("./pages/Settings.jsx"));
const SigmaProducts = lazy(() => import("./pages/SigmaProducts.jsx"));
const ProductIntelligence = lazy(() => import("./pages/ProductIntelligence.jsx"));
const ProfitReportPrint = lazy(() => import("./pages/ProfitReportPrint.jsx"));
const WebsiteProducts = lazy(() => import("./pages/WebsiteProducts.jsx"));
const NotFound = lazy(() => import("./pages/NotFound.jsx"));

function FullScreenLoader() {
  return (
    <div className="grid min-h-dvh place-items-center bg-charcoal">
      <Loader2 className="size-7 animate-spin text-accent" />
    </div>
  );
}

function PageLoader() {
  return (
    <div className="grid min-h-[40vh] place-items-center">
      <Loader2 className="size-6 animate-spin text-accent" />
    </div>
  );
}

function RequireAuth({ children, permission }) {
  const { status, can } = useAuth();
  const location = useLocation();
  if (status === "loading") return <FullScreenLoader />;
  if (status !== "signed-in") return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (permission && !can(permission)) return <Navigate to="/" replace />;
  return children;
}

const page = (Component, permission) => (
  <RequireAuth permission={permission}>
    <Suspense fallback={<PageLoader />}>
      <Component />
    </Suspense>
  </RequireAuth>
);

export default function App() {
  const { status } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={status === "loading" ? <FullScreenLoader /> : status === "signed-in" ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/orders/:id/invoice" element={page(Invoice)} />
      <Route path="/orders/offline/:billNo/invoice" element={page(OfflineInvoice)} />
      <Route path="/product-intelligence/report/print" element={page(ProfitReportPrint, "reports:read")} />
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route index element={page(Dashboard)} />
        <Route path="products" element={page(Products)} />
        <Route path="products/new" element={page(ProductAddFromSigma, "catalog:write")} />
        <Route path="products/:id" element={page(ProductForm)} />
        <Route path="categories" element={page(Categories)} />
        <Route path="orders" element={page(Orders)} />
        <Route path="orders/new" element={page(NewOrder, "orders:write")} />
        <Route path="orders/:id" element={page(OrderDetail)} />
        <Route path="customers" element={page(Customers)} />
        <Route path="customers/sigma/:key" element={page(SigmaCustomerDetail)} />
        <Route path="customers/:id" element={page(CustomerDetail)} />
        <Route path="inventory" element={page(Inventory)} />
        <Route path="sigma" element={page(SigmaProducts)} />
        <Route path="product-intelligence" element={page(ProductIntelligence, "reports:read")} />
        <Route path="website" element={page(WebsiteProducts)} />
        <Route path="analytics" element={page(Analytics)} />
        <Route path="coupons" element={page(Coupons)} />
        <Route path="banners" element={page(Banners)} />
        <Route path="reviews" element={page(Reviews)} />
        <Route path="reports" element={page(Reports, "reports:read")} />
        <Route path="settings" element={page(Settings)} />
        <Route path="*" element={page(NotFound)} />
      </Route>
    </Routes>
  );
}
