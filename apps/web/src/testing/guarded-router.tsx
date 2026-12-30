import { createContext, useContext, useState, type ReactNode } from "react";
import {
  createMemoryRouter,
  RouterProvider,
  type InitialEntry,
} from "react-router";

import { NavigationGuardHost } from "../components/app/navigation-guard-host";

const Screen = createContext<ReactNode>(null);

function CurrentScreen() {
  return useContext(Screen);
}

/** Mounts a screen the way the app does: in a data router whose root is the
 *  navigation guard host. Usable as Testing Library's `wrapper`. */
export function GuardedRouter({
  children,
  initialEntries = ["/"],
}: {
  children: ReactNode;
  initialEntries?: InitialEntry[];
}) {
  const [router] = useState(() =>
    createMemoryRouter(
      [
        {
          element: <NavigationGuardHost />,
          children: [{ path: "*", element: <CurrentScreen /> }],
        },
      ],
      { initialEntries },
    ),
  );
  return (
    <Screen.Provider value={children}>
      <RouterProvider router={router} />
    </Screen.Provider>
  );
}
