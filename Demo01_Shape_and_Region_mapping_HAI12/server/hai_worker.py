"""Minimal HOOPS AI 1.2 shape-similarity worker.
Protocol: one JSON request per stdin line; one reply line on stdout prefixed with @@JSON@@.
Same calls as tutorial 5b_cad_search_using_HOOPS_embeddings, with the 1.2 SIGNAL_v3 model.
argv: <env file with HOOPS_AI_LICENSE> <checkpoint .ckpt>"""
import sys, os, json, pathlib, traceback, collections

_out = sys.stdout
sys.stdout = sys.stderr  # keep library chatter off the protocol channel


def send(o):
    _out.write("@@JSON@@" + json.dumps(o) + "\n")
    _out.flush()


from hoops_ai.cadencoder import EncodeDataSpecifications
from hoops_ai.cadencoder.encode_cad_data import encode_cad_data
from hoops_ai.flowmanager.flow_builder import flowtask, create_flow
from hoops_ai.ml.EXPERIMENTAL import EmbeddingEncodingConfig

# Flow worker processes import this module; they inherit HOOPS_AI_LICENSE from the parent (set from the .env in init).
if os.environ.get("HOOPS_AI_LICENSE"):
    import hoops_ai as _hai
    _hai.set_license(os.environ["HOOPS_AI_LICENSE"], validate=True, silent=True)

# As scripts/region_matching_tasks.py (HAI 1.2 notebooks): the encoding HOOPS Embeddings SIGNAL v3 was trained with.
# It also stores every array RegionPart reads, so one dataset serves both shape search and region matching.
SEARCH_ENCODING = EmbeddingEncodingConfig().to_encode_specifications()


@flowtask.extract(name="gather", inputs=["cad_datasources"], outputs=["cad_dataset"])
def gather(source):  # called once per datasource item
    return [source]


@flowtask.transform(name="encode", inputs=["cad_dataset"], outputs=["cad_files_encoded"])
def encode(cad_file, cad_loader, storage):
    # default specifications: split_faces / split_closed_faces off, so face numbering stays the CAD file's own
    encode_cad_data(EncodeDataSpecifications(), cad_file, cad_loader, storage)
    return cad_file


@flowtask.transform(name="Encode for shape search and region matching", inputs=["cad_dataset"], outputs=["cad_files_encoded"])
def encode_for_search_and_matching(cad_file, cad_loader, storage):
    encode_cad_data(SEARCH_ENCODING, cad_file, cad_loader, storage)
    return storage.get_file_path("")


KIND_NAMES = {0: "plane", 1: "cylinder", 2: "cone", 3: "sphere", 4: "torus", 5: "freeform"}


def describe(part, faces):
    import numpy as np
    faces = sorted(int(f) for f in faces)
    kinds = collections.Counter(int(part.surface_kinds[f]) for f in faces)
    areas = np.array([float(part.face_areas[f]) for f in faces])
    text = ", ".join("%d %s" % (n, KIND_NAMES.get(k, "?")) for k, n in sorted(kinds.items(), key=lambda x: -x[1]))
    # where to look at the region from: area-weighted centre, mean outward normal, rough size (model units, as the viewer)
    w = areas / areas.sum() if areas.sum() > 0 else np.full(len(faces), 1.0 / len(faces))
    centers = np.array([np.asarray(part.face_centers[f], dtype=float).reshape(-1)[:3] for f in faces])
    center = (centers * w[:, None]).sum(0)
    normals = []
    for f in faces:
        n = np.asarray(part.face_normals[f], dtype=float).reshape(-1, 3)
        n = n[np.isfinite(n).all(1)]
        normals.append(n.mean(0) if len(n) else np.zeros(3))
    nrm = (np.array(normals) * w[:, None]).sum(0)
    nlen = float(np.linalg.norm(nrm))
    size = float(np.ptp(centers, axis=0).max()) + 2.0 * float(np.sqrt(areas.max())) if len(faces) else 1.0
    return {"faces": faces, "kinds": text, "area": round(float(areas.sum()), 2),
            "view": {"center": [round(float(c), 4) for c in center],
                     "normal": [round(float(c) / nlen, 4) for c in nrm] if nlen > 0.2 else None,
                     "size": round(max(size, 1e-3), 4),
                     # the part's diagonal in the same (file) units: the viewer may show the part in other units (an inch
                     # STEP file is shown in mm), so it scales center and size by its own diagonal / this one
                     "diag": round(float(getattr(part, "diagonal", 0) or 0), 6)}}


class Hai:
    def __init__(self, env_file, ckpt):
        self.env_file, self.ckpt = env_file, ckpt
        self.model = None
        self.searchers = {}
        self.matcher = None

    def init(self):
        if self.model is not None:
            return
        from dotenv import load_dotenv
        load_dotenv(self.env_file)
        import hoops_ai
        key = os.environ.get("HOOPS_AI_LICENSE")
        if not key:
            raise RuntimeError("HOOPS_AI_LICENSE not found in " + self.env_file)
        hoops_ai.set_license(key, validate=True)
        self.version = getattr(hoops_ai, "__version__", "?")
        from hoops_ai.ml.embeddings import HOOPSEmbeddings
        HOOPSEmbeddings.register_model(model_name="signal_v3", checkpoint_path=self.ckpt)
        self.model = HOOPSEmbeddings(model="signal_v3")

    def searcher(self, index):
        if index not in self.searchers:
            from hoops_ai.ml import CADSearch
            s = CADSearch(shape_model=self.model)
            s.load_shape_index(path=index)
            self.searchers[index] = s
        return self.searchers[index]

    def search(self, index, query, top_k):
        self.init()
        s = self.searcher(index)
        hits = s.search_by_shape(query, top_k=int(top_k))
        rows = hits[0] if hits and isinstance(hits[0], (list, tuple)) else hits
        out = []
        for h in rows:
            meta = getattr(h, "metadata", None) or {}
            keep = {k: str(meta[k]) for k in ("png_path", "cad_file", "body_index") if k in meta and meta[k] is not None}
            if getattr(h, "body_index", None) is not None:  # as in find_and_transfer.ipynb: hit.body_index
                keep["body_index"] = str(h.body_index)
            out.append({"id": str(h.id), "score": float(h.score), "meta": keep})
        return {"version": self.version, "hits": out}

    def diag(self, index, query, top_k):
        """Unfiltered search: keeps the self-match and every score, so the score scale can be judged."""
        self.init()
        s = self.searcher(index)
        out, k = None, int(top_k)
        while k >= 1 and out is None:
            try:
                hits = s.search_by_shape(query, top_k=k)
                rows = hits[0] if hits and isinstance(hits[0], (list, tuple)) else hits
                out = [{"id": str(h.id), "score": float(h.score),
                        "meta": {str(a): str(b)[:80] for a, b in (getattr(h, "metadata", None) or {}).items()}} for h in rows]
            except Exception:
                k -= 1
        return {"version": self.version, "asked": int(top_k), "returned": len(out or []), "hits": out or []}

    def encode_part(self, cad, out_dir):
        """Encode one CAD file into its own .flow corpus once; later calls reuse it."""
        out_dir = pathlib.Path(out_dir)
        marker = out_dir / "corpus.json"
        if marker.is_file():
            flow = json.loads(marker.read_text(encoding="utf-8"))["flow"]
            if os.path.isfile(flow):
                return flow
        out_dir.mkdir(parents=True, exist_ok=True)
        flow = create_flow(name="part", tasks=[gather, encode], flows_outputdir=str(out_dir), max_workers=1,
                           auto_dataset_export=True, export_visualization=False)
        res = flow.process(inputs={"cad_datasources": [cad]})
        flow_file = str(res[2])
        marker.write_text(json.dumps({"cad": cad, "flow": flow_file}), encoding="utf-8")
        return flow_file

    def load_pair(self, first, second, first_dir, second_dir, first_body=0, second_body=0, first_flow=None, second_flow=None):
        """Two RegionParts, read from an encode-once library dataset when the file is in one, else encoded once on its own."""
        self.init()
        from hoops_ai.storage.catalog import Catalog
        from hoops_ai.region_matching import RegionMatcher, RegionPart
        f1 = first_flow if first_flow and os.path.isfile(first_flow) else self.encode_part(first, first_dir)
        f2 = second_flow if second_flow and os.path.isfile(second_flow) else self.encode_part(second, second_dir)
        corpora = {"a": pathlib.Path(f1)} if os.path.normcase(f1) == os.path.normcase(f2) else {"a": pathlib.Path(f1), "b": pathlib.Path(f2)}
        cat = Catalog.open(corpora)
        try:
            k1, k2 = cat.find(pathlib.Path(first)), cat.find(pathlib.Path(second))
            if not k1 or not k2:
                raise RuntimeError("Encoding produced no body for %s" % os.path.basename(first if not k1 else second))
            # the body a search hit named (a multi-body file has one PartKey per body); first body if out of range
            pick = lambda keys, b: next((k for k in keys if k.body_index == int(b)), keys[0])
            key1, key2 = pick(k1, first_body), pick(k2, second_body)
            parts = []
            for key, name in ((key1, first), (key2, second)):
                try:
                    parts += RegionPart.from_catalog(cat, [key])
                except ValueError as e:  # e.g. faces that get no sample inside, even sampled denser (tutorial section 9)
                    raise RuntimeError("HOOPS AI cannot prepare %s for region matching: %s" % (os.path.basename(name), e))
        finally:
            cat.close()
        if self.matcher is None:
            self.matcher = RegionMatcher(workers=4)  # worker processes search region candidates in parallel
        return parts[0], parts[1], key1, key2, len(k1), len(k2)

    def result(self, rmap, p1, p2, key1, key2, n1, n2):
        pairs = [{"source": describe(p1, p.source.faces), "target": describe(p2, p.target.faces) if p.target else None,
                  "score": float(p.score), "flags": sorted(f.value for f in p.flags)} for p in rmap.pairs]
        return {"version": self.version, "aligned": bool(rmap.aligned), "pairs": pairs,
                "added": [describe(p2, a.faces) for a in rmap.added],
                "bodies": [n1, n2], "body_index": [int(key1.body_index), int(key2.body_index)],
                "source_kinds": [int(k) for k in p1.surface_kinds], "target_kinds": [int(k) for k in p2.surface_kinds]}

    def map_parts(self, source, target, source_dir, target_dir, limit, source_body=0, target_body=0,
                  source_flow=None, target_flow=None):
        """HOOPS AI 1.2 region mapping: each detected region of the source part and its counterpart on the target."""
        sp, tp, sk, tk, ns, nt = self.load_pair(source, target, source_dir, target_dir, source_body, target_body, source_flow, target_flow)
        return self.result(self.matcher.map_parts(sp, tp, limit=int(limit)), sp, tp, sk, tk, ns, nt)

    def map_selection(self, query, other, faces, query_dir, other_dir, query_body=0, other_body=0, query_flow=None, other_flow=None):
        """Faces the user selected on one part -> counterpart on the other (RegionQuery + map_regions, as in the tutorials).
        Connected faces form one region; faces that are not connected form separate regions."""
        from hoops_ai.region_matching import RegionQuery
        qp, op, qk, ok_, nq, no = self.load_pair(query, other, query_dir, other_dir, query_body, other_body, query_flow, other_flow)
        n = len(qp.face_areas)
        bad = [f for f in faces if not 0 <= int(f) < n]
        if bad:
            raise RuntimeError("Selected faces %s are not on this body (it has %d faces)" % (bad[:5], n))
        q = RegionQuery(qp, frozenset(int(f) for f in faces))
        return self.result(self.matcher.map_regions(q, op), qp, op, qk, ok_, nq, no)

    def build_library(self, files, out, dataset_dir, workers=4):
        """Encode once (find_and_transfer.ipynb): one flow with the SIGNAL v3 encoding and thumbnails, embeddings from
        that dataset, a search index. Region matching later reads its parts from the same dataset."""
        self.init()
        from hoops_ai.dataset import DatasetLoader
        from hoops_ai.ml import CADSearch
        pathlib.Path(dataset_dir).mkdir(parents=True, exist_ok=True)
        flow = create_flow(name="library", tasks=[gather, encode_for_search_and_matching], flows_outputdir=str(dataset_dir),
                           max_workers=int(workers), export_visualization=True)
        _, _, flow_path = flow.process(inputs={"cad_datasources": list(files)}, clean_ouput_dir=True)
        loader = DatasetLoader(flow_file=pathlib.Path(flow_path), graph_source="dataset")
        batch = self.model.embed_from_dataset(loader, show_progress=False)
        search = CADSearch(shape_model=self.model)
        search.index_shape(batch)
        pathlib.Path(out).parent.mkdir(parents=True, exist_ok=True)
        search.save_shape_index(out)
        self.searchers.pop(out, None)
        done = {os.path.normcase(str(i)) for i in batch.ids}
        return {"files": len(files), "indexed": len(batch.ids), "flow": str(flow_path),
                "failed": [f for f in files if os.path.normcase(str(f)) not in done]}

    def build_index(self, folder, out, formats=None, files=None):
        self.init()
        from hoops_ai.storage import CADFileRetriever, LocalStorageProvider
        from hoops_ai.ml import CADSearch
        if not files:
            files = CADFileRetriever(storage_provider=LocalStorageProvider(directory_path=folder),
                                     formats=formats or [".stp", ".step"]).get_file_list()
        if not files:
            raise RuntimeError("No CAD files found in " + str(folder))
        batch = self.model.embed_shape_batch(files, num_workers=4, show_progress=False,
                                             specifications={"generate_images": False})
        s = CADSearch(shape_model=self.model)
        s.index_shape(batch)
        s.save_shape_index(out)
        self.searchers.pop(out, None)
        done = {str(i) for i in batch.ids}
        return {"files": len(files), "indexed": len(batch.ids), "failed": [str(f) for f in files if str(f) not in done]}


def main():
    hai = Hai(sys.argv[1], sys.argv[2])
    send({"event": "started"})
    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        try:
            c = req["cmd"]
            if c == "init":
                hai.init(); res = {"ready": True, "version": hai.version}
            elif c == "search":
                res = hai.search(req["index"], req["query"], req.get("top_k", 6))
            elif c == "diag":
                res = hai.diag(req["index"], req["query"], req.get("top_k", 15))
            elif c == "map_parts":
                res = hai.map_parts(req["source"], req["target"], req["source_dir"], req["target_dir"], req.get("limit", 20),
                                    req.get("source_body", 0), req.get("target_body", 0),
                                    req.get("source_flow"), req.get("target_flow"))
            elif c == "map_selection":
                res = hai.map_selection(req["query"], req["other"], req["faces"], req["query_dir"], req["other_dir"],
                                        req.get("query_body", 0), req.get("other_body", 0), req.get("query_flow"), req.get("other_flow"))
            elif c == "build_library":
                res = hai.build_library(req["files"], req["out"], req["dataset_dir"], req.get("workers", 4))
            elif c == "build_index":
                res = hai.build_index(req["folder"], req["out"], req.get("formats"), req.get("files"))
            else:
                raise RuntimeError("unknown cmd " + str(c))
            send({"id": req.get("id"), "ok": True, "result": res})
        except Exception as e:
            traceback.print_exc()
            send({"id": req.get("id"), "ok": False, "error": "%s: %s" % (type(e).__name__, e)})


if __name__ == "__main__":  # required: embed_shape_batch spawns processes on Windows
    main()
