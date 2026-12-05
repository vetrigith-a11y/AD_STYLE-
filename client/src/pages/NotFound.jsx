import { Compass } from "lucide-react";
import { Link } from "react-router-dom";
import { Button, EmptyState, GlassCard } from "../components/ui/primitives.jsx";

export default function NotFound() {
  return (
    <GlassCard>
      <EmptyState icon={Compass} title="Page not found" description="This page doesn't exist or has moved." action={<Link to="/"><Button variant="primary">Back to dashboard</Button></Link>} />
    </GlassCard>
  );
}
