import { useState } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";
import { ProjectFavicon } from "./ProjectFavicon";
import { projectIconUrl } from "./project-icons";
import { PROJECT_ICONS_CHANNEL } from "./realtime-channels";

export interface ForeignProject {
  id: string;
  name: string | null;
}

/**
 * The project icon on a child from another project than its parent. Only
 * these rows subscribe to icon updates; same-project rows draw nothing.
 */
export function ForeignProjectMark({ project }: { project: ForeignProject }) {
  const [iconRevision, setIconRevision] = useState(0);
  useRealtime(PROJECT_ICONS_CHANNEL, () => {
    setIconRevision((revision) => revision + 1);
  });
  return (
    <span data-foreign-project={project.id} className="flex shrink-0 items-center pl-1">
      <ProjectFavicon src={projectIconUrl(project.id, iconRevision)} name={project.name} className="size-3" />
    </span>
  );
}
