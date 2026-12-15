"""One-off explorer: inventories the installed hoops_ai package (modules, public names, signatures, docstrings)
and copies its .pyi stubs, so we can see the 1.2 region APIs. Writes data/explore/ next to the app. No license needed."""
import sys, os, json, inspect, importlib, pkgutil, pathlib, shutil, traceback, site

out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
report = {"python": sys.version, "modules": {}, "errors": {}}
sp = [p for p in site.getsitepackages() if p.endswith("site-packages")]
report["site_packages"] = sp
for root in sp:
    stubs = pathlib.Path(root) / "hoops_ai-stubs"
    if stubs.is_dir():
        shutil.copytree(stubs, out / "stubs", dirs_exist_ok=True)
    dist = pathlib.Path(root) / "hoops_ai-1.2.0.dist-info" / "RECORD"
    if dist.is_file():
        shutil.copy(dist, out / "RECORD.txt")

import hoops_ai
report["version"] = getattr(hoops_ai, "__version__", "?")
report["file"] = getattr(hoops_ai, "__file__", None)
names = ["hoops_ai"]
try:
    names += [m.name for m in pkgutil.walk_packages(hoops_ai.__path__, "hoops_ai.")]
except Exception as e:
    report["errors"]["walk"] = repr(e)
for name in names:
    try:
        mod = importlib.import_module(name)
    except Exception as e:
        report["errors"][name] = "%s: %s" % (type(e).__name__, e); continue
    entry = {}
    for attr in sorted(n for n in dir(mod) if not n.startswith("_")):
        try:
            obj = getattr(mod, attr)
        except Exception:
            continue
        if inspect.ismodule(obj):
            continue
        item = {"kind": type(obj).__name__, "from": getattr(obj, "__module__", None)}
        try: item["sig"] = str(inspect.signature(obj))
        except Exception: pass
        doc = inspect.getdoc(obj)
        if doc: item["doc"] = doc[:1500]
        if inspect.isclass(obj):
            meths = {}
            for m, f in inspect.getmembers(obj):
                if m.startswith("_") and m != "__init__":
                    continue
                if not callable(f):
                    continue
                d = {}
                try: d["sig"] = str(inspect.signature(f))
                except Exception: pass
                fd = inspect.getdoc(f)
                if fd: d["doc"] = fd[:1200]
                meths[m] = d
            item["methods"] = meths
        entry[attr] = item
    report["modules"][name] = entry
(out / "inventory.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
print("wrote", out)
