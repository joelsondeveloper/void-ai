/** The line icons of the interface (24 px grid, 1.6 stroke). The HUD kit keeps its own set in hud/shared.tsx. */
export type IconName = "plus" | "arrow" | "focus" | "workspace" | "message" | "layers" | "menu" | "chevron" | "activity" | "close" | "exit";
const paths: Record<IconName, string> = {
  plus: "M12 5v14M5 12h14", arrow: "M5 12h14m-6-6 6 6-6 6",
  focus: "M9 4H4v5m11-5h5v5m-5 11h5v-5m-11 5H4v-5m8-3h.01",
  workspace: "M4 5h16v14H4zM10 5v14", message: "M5 5h14v11H9l-4 3z",
  layers: "m12 4 8 5-8 5-8-5 8-5zm-8 9 8 5 8-5m-16 4 8 5 8-5",
  menu: "M5 7h14M5 12h14M5 17h14", chevron: "m7 10 5 5 5-5",
  activity: "M3 12h4l3-6 4 12 3-6h4", close: "m6 6 12 12M18 6 6 18",
  exit: "M10 5H5v14h5m4-11 4 4-4 4m4-4H9",
};
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
