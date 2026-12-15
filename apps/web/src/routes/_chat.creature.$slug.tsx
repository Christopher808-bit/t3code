import { createFileRoute } from "@tanstack/react-router";

import { SidebarInset } from "../components/ui/sidebar";
import { CreatureShellPane } from "../integrations/wilddeck/CreatureShellPane";

function CreatureRouteView() {
  const { slug } = Route.useParams();
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <CreatureShellPane key={slug} creatureSlug={slug} />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/creature/$slug")({
  component: CreatureRouteView,
});
