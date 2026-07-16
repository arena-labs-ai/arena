import { createContext, useContext, useState } from "react";
import { cn } from "../../lib/utils.js";

// State-based tabs (no Radix). Usage:
//   <Tabs defaultValue="a">
//     <TabsList><TabsTrigger value="a">A</TabsTrigger>…</TabsList>
//     <TabsContent value="a">…</TabsContent>
//   </Tabs>
const TabsContext = createContext(null);

export function Tabs({ defaultValue, value, onValueChange, className, children, ...props }) {
  const [internal, setInternal] = useState(defaultValue);
  const active = value ?? internal;
  const setActive = onValueChange ?? setInternal;
  return (
    <TabsContext.Provider value={{ active, setActive }}>
      <div className={cn(className)} {...props}>{children}</div>
    </TabsContext.Provider>
  );
}

export function TabsList({ className, ...props }) {
  return (
    <div
      className={cn(
        "inline-flex h-10 items-center justify-center rounded-md bg-muted p-1 text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({ value, className, ...props }) {
  const { active, setActive } = useContext(TabsContext);
  const selected = active === value;
  return (
    <button
      type="button"
      onClick={() => setActive(value)}
      data-state={selected ? "active" : "inactive"}
      className={cn(
        "inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "bg-background text-foreground shadow-sm" : "hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ value, className, ...props }) {
  const { active } = useContext(TabsContext);
  if (active !== value) return null;
  return <div className={cn("mt-2 focus-visible:outline-none", className)} {...props} />;
}
