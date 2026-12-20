/**
 * UI Components - Barrel Export
 *
 * Central export point for all UI components in the Orion Design System.
 *
 * @example
 * import { Button, Input, Textarea, Tooltip } from '@/components/ui'
 */

export { Button, buttonVariants, type ButtonProps } from './button';
export { AgentDot, type AgentDotProps, type AgentDotVariant } from './agent-dot';
export { Alert, AlertTitle, AlertDescription } from './alert';
export { Badge, badgeVariants, type BadgeProps } from './badge';
export { Calendar, CalendarDayButton } from './calendar';
export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardDescription,
  CardContent,
  cardVariants,
  type CardProps,
} from './card';
// NOTE: chart components are intentionally NOT re-exported here — chart.tsx
// pulls in all of recharts, and re-exporting it from the barrel would put
// recharts in every chunk that imports '@/components/ui' (dev-webpack does not
// tree-shake). Import from '@/components/ui/chart' directly.
export { DropdownMenu, type DropdownMenuItem, type DropdownMenuProps } from './dropdown-menu';
export { RowActionsMenu, type RowAction, type RowActionsMenuProps } from './RowActionsMenu';
export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from './dialog';
export { IconifyIcon, type IconifyIconProps } from './IconifyIcon';
export { Icon, type IconProps } from './icon';
export { Input, type InputProps } from './input';
export { OrionLogo, type OrionLogoProps } from './OrionLogo';
export { Pill, PillDot, pillVariants, type PillProps, type PillDotProps } from './pill';
export { Progress } from './progress';
export { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './resizable';
export {
  SegmentedControl,
  type SegmentedControlOption,
  type SegmentedControlProps,
} from './segmented-control';
export { SectionLabel, type SectionLabelProps } from './section-label';
export { Text, textVariants, type TextProps } from './text';
export { Textarea, type TextareaProps } from './textarea';
export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
} from './table';
export { ToggleSwitch, type ToggleSwitchProps } from './toggle-switch';
export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from './tooltip';
export { ShortcutHint, ShortcutHintCompact, type ShortcutHintProps } from './shortcut-hint';
