/**
 * uSES bridge: turns any bare observable snapshot source into a typed
 * selector hook. Client-side-rendered only, so no server snapshot is wired.
 * This is the ONE hook constructor in the client stack — engines and hosts
 * traffic in bare sources; binding happens on the React side.
 *
 * `useSyncExternalStoreWithSelector` is adapted from React's MIT-licensed
 * `use-sync-external-store/with-selector` (`LICENSE.react`) directly over
 * React 19's built-in `useSyncExternalStore`.
 */
import { useDebugValue, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
function useSyncExternalStoreWithSelector(subscribe, getSnapshot, selector, isEqual) {
    const instRef = useRef(null);
    let inst = instRef.current;
    if (inst === null) {
        inst = { hasValue: false, value: undefined };
        instRef.current = inst;
    }
    const getSelection = useMemo(() => {
        let hasMemo = false;
        let memoizedSnapshot;
        let memoizedSelection;
        return () => {
            const nextSnapshot = getSnapshot();
            if (!hasMemo) {
                hasMemo = true;
                memoizedSnapshot = nextSnapshot;
                const nextSelection = selector(nextSnapshot);
                if (isEqual !== undefined && inst.hasValue) {
                    const currentSelection = inst.value;
                    if (isEqual(currentSelection, nextSelection)) {
                        memoizedSelection = currentSelection;
                        return currentSelection;
                    }
                }
                memoizedSelection = nextSelection;
                return nextSelection;
            }
            const prevSelection = memoizedSelection;
            if (Object.is(memoizedSnapshot, nextSnapshot))
                return prevSelection;
            const nextSelection = selector(nextSnapshot);
            if (isEqual !== undefined && isEqual(prevSelection, nextSelection)) {
                memoizedSnapshot = nextSnapshot;
                return prevSelection;
            }
            memoizedSnapshot = nextSnapshot;
            memoizedSelection = nextSelection;
            return nextSelection;
        };
    }, [getSnapshot, selector, isEqual, inst]);
    const value = useSyncExternalStore(subscribe, getSelection);
    useEffect(() => {
        inst.hasValue = true;
        inst.value = value;
    }, [inst, value]);
    useDebugValue(value);
    return value;
}
export function bindSnapshotSelector(w) {
    const subscribe = (fn) => w.subscribe(fn);
    const getSnapshot = () => w.getSnapshot();
    return function useSelector(sel, eq) {
        return useSyncExternalStoreWithSelector(subscribe, getSnapshot, sel, eq);
    };
}
