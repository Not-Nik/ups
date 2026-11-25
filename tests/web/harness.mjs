import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));
// tournament.html's own scripts, in its order.
const SCRIPTS = ['common.js', 'auth.js', 'app.js', 'bracket.js', 'incidents.js', 'standings.js', 'roster.js', 'leaderboard.js', 'presenter.js', 'presenter-editor.js'];

// One inert element: every property is the element, every call returns it. It is never
// thenable, converts to '' and iterates nothing, so load-time DOM code runs harmlessly.
function stubElement() {
    const stub = new Proxy(function () {}, {
        get(_, prop) {
            if (prop === 'then') return undefined;
            if (prop === Symbol.toPrimitive) return () => '';
            if (prop === Symbol.iterator) return function* () {};
            return stub;
        },
        set: () => true,
        apply: () => stub,
    });
    return stub;
}

function memoryStorage() {
    const items = new Map();
    return {
        getItem: key => items.has(key) ? items.get(key) : null,
        setItem: (key, value) => void items.set(key, String(value)),
        removeItem: key => void items.delete(key),
    };
}

// Load the page scripts, in page order, into one vm context. Returns run(expr), which
// evaluates expr there: top-level consts are not properties of the context, so this is
// the only way to reach them.
export function loadPage(extraFiles = []) {
    const el = stubElement();
    const context = {
        document: {
            getElementById: () => el,
            querySelector: () => el,
            createElement: () => el,
            querySelectorAll: () => [],
            addEventListener() {},
            removeEventListener() {},
            documentElement: {dataset: {}},
            body: el,
        },
        localStorage: memoryStorage(),
        sessionStorage: memoryStorage(),
        location: {search: ''},
        history: {pushState() {}, replaceState() {}},
        matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
        URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval, console,
    };
    context.window = context;
    vm.createContext(context);
    for (const file of [...SCRIPTS, ...extraFiles]) {
        vm.runInContext(readFileSync(WEB + file, 'utf8'), context, {filename: file});
    }
    return expr => vm.runInContext(expr, context);
}
