import { DM_Serif_Display, Montserrat } from "next/font/google";
import "@/components/planner/plannerTheme.css";

const display = DM_Serif_Display({
  weight: "400",
  subsets: ["latin"],
  display: "swap",
  variable: "--font-planner-display",
});

const sans = Montserrat({
  weight: ["400", "500", "600", "700", "800"],
  subsets: ["latin"],
  display: "swap",
  variable: "--font-planner-sans",
});

export default function PlannerPortalLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${display.variable} ${sans.variable}`}>{children}</div>;
}
