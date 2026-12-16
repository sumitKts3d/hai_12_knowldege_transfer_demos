"""Probe HOOPS AI 1.2 region matching end to end on two STEP files.
Encode both into a .flow corpus -> Catalog -> RegionPart -> detect_regions / map_parts. Every step is logged
to <out>/probe.json, including failures, so we learn the real behaviour of the undocumented API.
argv: <env file> <out dir> <source.stp> <target.stp>"""
import sys, os, json, time, pathlib, traceback

from hoops_ai.cadencoder import EncodeDataSpecifications
from hoops_ai.cadencoder.encode_cad_data import encode_cad_data
from hoops_ai.flowmanager.flow_builder import flowtask, create_flow


# Module level: the flow pickles tasks into spawned worker processes (Windows).
@flowtask.extract(name="gather", inputs=["cad_datasources"], outputs=["cad_dataset"])
def gather(source):  # called once per datasource item; returns that item's CAD files
    return [source]


@flowtask.transform(name="encode", inputs=["cad_dataset"], outputs=["cad_files_encoded"])
def encode(cad_file, cad_loader, storage):
    encode_cad_data(EncodeDataSpecifications(), cad_file, cad_loader, storage)
    return cad_file


def main():
    envf, out, src, tgt = sys.argv[1], pathlib.Path(sys.argv[2]), sys.argv[3], sys.argv[4]
    out.mkdir(parents=True, exist_ok=True)
    log = {"steps": [], "source": src, "target": tgt}
    def step(name, fn):
        t = time.time()
        try:
            v = fn(); log["steps"].append({"step": name, "ok": True, "s": round(time.time() - t, 1)}); return v
        except Exception as e:
            log["steps"].append({"step": name, "ok": False, "s": round(time.time() - t, 1),
                                 "error": "%s: %s" % (type(e).__name__, e), "trace": traceback.format_exc()[-2500:]})
            raise
        finally:
            (out / "probe.json").write_text(json.dumps(log, indent=1, default=str), encoding="utf-8")

    from dotenv import load_dotenv
    load_dotenv(envf)
    import hoops_ai
    step("license", lambda: hoops_ai.set_license(os.environ["HOOPS_AI_LICENSE"], validate=True))
    # embedding of the source alone, as search_by_shape does it: record the exact error and traceback
    if os.environ.get("PROBE_EMBED"):
        from hoops_ai.ml.embeddings import HOOPSEmbeddings
        HOOPSEmbeddings.register_model(model_name="v3", checkpoint_path=os.environ["PROBE_EMBED"])
        emb = HOOPSEmbeddings(model="v3")
        try:
            step("embed_shape_source", lambda: emb.embed_shape(src))
        except Exception:
            pass
        try:
            b = emb.embed_shape_batch([src], num_workers=1, show_progress=False, specifications={"generate_images": False})
            log["embed_batch"] = {"ids": [str(i) for i in b.ids], "metadata": str(getattr(b, "metadata", None))[:3000]}
        except Exception as e:
            log["embed_batch"] = {"error": "%s: %s" % (type(e).__name__, e), "trace": traceback.format_exc()[-2500:]}
    log["encode_defaults"] = EncodeDataSpecifications().model_dump(mode="json")

    def run_flow():
        flow = create_flow(name="region_probe", tasks=[gather, encode], flows_outputdir=str(out / "flows"),
                           max_workers=2, auto_dataset_export=True, export_visualization=False)
        res = flow.process(inputs={"cad_datasources": [src, tgt]})
        return res
    res = step("encode_flow", run_flow)
    flow_file = res[2] if isinstance(res, tuple) and len(res) > 2 else None
    log["flow_file"] = str(flow_file)

    from hoops_ai.storage.catalog import Catalog
    cat = step("catalog_open", lambda: Catalog.open(pathlib.Path(flow_file)))
    log["catalog_parts"] = step("catalog_parts", lambda: cat.parts().to_pylist()[:10])
    skeys = step("find_source", lambda: cat.find(pathlib.Path(src)))
    tkeys = step("find_target", lambda: cat.find(pathlib.Path(tgt)))
    log["source_keys"], log["target_keys"] = [str(k) for k in skeys], [str(k) for k in tkeys]

    from hoops_ai.region_matching import RegionMatcher, RegionPart
    sp, tp = step("region_parts", lambda: RegionPart.from_catalog(cat, [skeys[0], tkeys[0]]))
    log["source_faces"], log["target_faces"] = int(len(sp.face_indices)), int(len(tp.face_indices))
    log["length_unit_scale"] = [sp.length_unit_scale, tp.length_unit_scale]
    # per-face dump, to check HAI face index == viewer face index (kind, area, centre per face)
    for tag, part in (("source", sp), ("target", tp)):
        log[tag + "_face_dump"] = {"face_indices": [int(x) for x in part.face_indices[:5]] + ["..."],
            "kinds": [int(x) for x in part.surface_kinds], "types": [int(x) for x in part.face_types],
            "areas": [round(float(x), 3) for x in part.face_areas],
            "centers": [[round(float(c), 3) for c in row] for row in part.face_centers]}

    m = RegionMatcher()
    det = step("detect_regions_source", lambda: m.detect_regions(sp, limit=20))
    log["detected_source"] = [{"faces": sorted(d.region.faces), "interest": d.interest} for d in det]
    det_t = step("detect_regions_target", lambda: m.detect_regions(tp, limit=20))
    log["detected_target"] = [{"faces": sorted(d.region.faces), "interest": d.interest} for d in det_t]
    rmap = step("map_parts", lambda: m.map_parts(sp, tp, limit=15))
    log["map"] = {"aligned": rmap.aligned, "added": [sorted(a.faces) for a in rmap.added],
                  "pairs": [{"source": sorted(p.source.faces), "target": sorted(p.target.faces) if p.target else None,
                             "score": p.score, "native_score": p.native_score, "flags": [f.value for f in p.flags]}
                            for p in rmap.pairs]}
    step("done", lambda: None)
    m.close(); cat.close()

if __name__ == "__main__":  # required on Windows: the flow spawns worker processes
    main()
