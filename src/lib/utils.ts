import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        'text-orion-2xs',
        'text-orion-xs',
        'text-orion-sm',
        'text-orion-base',
        'text-orion-md',
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
