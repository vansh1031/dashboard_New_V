"""Model catalogue, training and live inference.

A model predicts one *dependent* parameter (the target) from selected *independent*
sensors. Two optional settings turn it into a forecaster:
    lags     - how many past samples of each feature are fed in (time context)
    horizon  - how many samples ahead the target is predicted (0 = "virtual sensor",
               i.e. estimate the target right now from the other sensors)
"""
import json
import os
import re
import time

import joblib
import numpy as np
import pandas as pd
from sklearn.base import BaseEstimator, RegressorMixin
from sklearn.ensemble import ExtraTreesRegressor, GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression, Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.neighbors import KNeighborsRegressor
from sklearn.neural_network import MLPRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVR

try:
    import torch
    from torch import nn
    TORCH = True
except Exception:
    TORCH = False

try:
    from xgboost import XGBRegressor
    XGB = True
except Exception:
    XGB = False


def cuda_available():
    return bool(TORCH and torch.cuda.is_available())


# ----------------------------------------------------------------------------- LSTM (GPU)
if TORCH:
    class _LSTMNet(nn.Module):
        def __init__(self, n_features, hidden):
            super().__init__()
            self.lstm = nn.LSTM(n_features, hidden, num_layers=2, batch_first=True, dropout=0.1)
            self.head = nn.Sequential(nn.Linear(hidden, hidden // 2), nn.ReLU(), nn.Linear(hidden // 2, 1))

        def forward(self, x):
            out, _ = self.lstm(x)
            return self.head(out[:, -1, :]).squeeze(-1)


class TorchLSTMRegressor(BaseEstimator, RegressorMixin):
    """LSTM over the lag window. Runs on the Orin GPU (CUDA) when PyTorch for JetPack is installed."""

    def __init__(self, n_features=1, hidden=64, epochs=60, lr=2e-3, batch_size=256):
        self.n_features = n_features
        self.hidden = hidden
        self.epochs = epochs
        self.lr = lr
        self.batch_size = batch_size

    def _seq(self, X):
        X = np.asarray(X, dtype=np.float32)
        return X.reshape(X.shape[0], X.shape[1] // self.n_features, self.n_features)

    def fit(self, X, y):
        device = "cuda" if torch.cuda.is_available() else "cpu"
        Xs = torch.tensor(self._seq(X))
        y = np.asarray(y, dtype=np.float32)
        self.y_mean_, self.y_std_ = float(y.mean()), float(y.std() or 1.0)
        ys = torch.tensor((y - self.y_mean_) / self.y_std_)
        self.net_ = _LSTMNet(self.n_features, self.hidden).to(device)
        opt = torch.optim.Adam(self.net_.parameters(), lr=self.lr)
        loss_fn = nn.MSELoss()
        n = len(Xs)
        self.net_.train()
        for _ in range(self.epochs):
            perm = torch.randperm(n)
            for i in range(0, n, self.batch_size):
                idx = perm[i:i + self.batch_size]
                xb, yb = Xs[idx].to(device), ys[idx].to(device)
                opt.zero_grad()
                loss = loss_fn(self.net_(xb), yb)
                loss.backward()
                opt.step()
        self.net_.eval()
        self.device_ = device
        return self

    def predict(self, X):
        device = "cuda" if torch.cuda.is_available() else "cpu"
        self.net_.to(device)
        with torch.no_grad():
            out = self.net_(torch.tensor(self._seq(X)).to(device)).cpu().numpy()
        return out * self.y_std_ + self.y_mean_

    def __getstate__(self):
        state = self.__dict__.copy()
        if "net_" in state:
            state["net_state_"] = {k: v.cpu() for k, v in self.net_.state_dict().items()}
            del state["net_"]
        return state

    def __setstate__(self, state):
        net_state = state.pop("net_state_", None)
        self.__dict__.update(state)
        if net_state is not None and TORCH:
            self.net_ = _LSTMNet(self.n_features, self.hidden)
            self.net_.load_state_dict(net_state)
            self.net_.eval()


# ----------------------------------------------------------------------------- catalogue
def algorithm_catalogue():
    algos = {
        "linear": {"label": "Linear Regression", "fast": True,
                   "build": lambda nf: LinearRegression()},
        "ridge": {"label": "Ridge Regression", "fast": True,
                  "build": lambda nf: Ridge(alpha=1.0)},
        "random_forest": {"label": "Random Forest", "fast": True,
                          "build": lambda nf: RandomForestRegressor(n_estimators=150, max_depth=16, n_jobs=-1, random_state=0)},
        "extra_trees": {"label": "Extra Trees", "fast": True,
                        "build": lambda nf: ExtraTreesRegressor(n_estimators=200, n_jobs=-1, random_state=0)},
        "gradient_boosting": {"label": "Gradient Boosting", "fast": False,
                              "build": lambda nf: GradientBoostingRegressor(n_estimators=300, max_depth=3, learning_rate=0.05, random_state=0)},
        "svr": {"label": "Support Vector Regression (RBF)", "fast": False, "max_rows": 6000,
                "build": lambda nf: SVR(C=10.0, epsilon=0.05)},
        "knn": {"label": "K-Nearest Neighbours", "fast": True,
                "build": lambda nf: KNeighborsRegressor(n_neighbors=7, weights="distance")},
        "mlp": {"label": "Neural Network (MLP)", "fast": False,
                "build": lambda nf: MLPRegressor(hidden_layer_sizes=(64, 32), max_iter=600, early_stopping=True, random_state=0)},
    }
    if XGB:
        algos["xgboost"] = {
            "label": "XGBoost" + (" (GPU)" if cuda_available() else ""), "fast": True,
            "build": lambda nf: XGBRegressor(n_estimators=400, max_depth=5, learning_rate=0.05, tree_method="hist",
                                             device="cuda" if cuda_available() else "cpu"),
        }
    if TORCH:
        algos["lstm"] = {
            "label": "LSTM Deep Learning" + (" (GPU)" if cuda_available() else " (CPU)"), "fast": False,
            "build": lambda nf: TorchLSTMRegressor(n_features=nf),
        }
    return algos


def public_catalogue():
    return [{"key": k, "label": v["label"], "fast": v["fast"]} for k, v in algorithm_catalogue().items()]


# ----------------------------------------------------------------------------- features
def feature_names(features, lags):
    return [f"{f}[t-{lag}]" if lag else f"{f}[t]" for lag in range(lags, -1, -1) for f in features]


def make_features(df, features, lags):
    """Lag-major column order (oldest -> newest), which the LSTM reshapes into a sequence."""
    cols = {}
    for lag in range(lags, -1, -1):
        for f in features:
            name = f"{f}[t-{lag}]" if lag else f"{f}[t]"
            cols[name] = df[f].shift(lag)
    return pd.DataFrame(cols)


def build_dataset(df, features, target, lags, horizon):
    X = make_features(df, features, lags)
    y = df[target].shift(-horizon)
    mask = X.notna().all(axis=1) & y.notna()
    return X[mask].to_numpy(dtype=float), y[mask].to_numpy(dtype=float), df.loc[mask, "timestamp"].to_numpy() if "timestamp" in df else None


def _importances(model, n_features_raw, features, lags):
    est = model.steps[-1][1]
    imp = None
    if hasattr(est, "feature_importances_"):
        imp = np.asarray(est.feature_importances_, dtype=float)
    elif hasattr(est, "coef_"):
        imp = np.abs(np.ravel(est.coef_))
    if imp is None or len(imp) != n_features_raw:
        return None
    per_sensor = {f: 0.0 for f in features}
    for name, v in zip(feature_names(features, lags), imp):
        per_sensor[name.split("[")[0]] += float(v)
    total = sum(per_sensor.values()) or 1.0
    return {k: round(v / total, 4) for k, v in sorted(per_sensor.items(), key=lambda kv: -kv[1])}


def slug(s):
    return re.sub(r"[^A-Za-z0-9_.-]+", "-", s).strip("-")[:80]


# ----------------------------------------------------------------------------- training
def train_model(df, algorithm, target, features, lags=0, horizon=0, test_fraction=0.2,
                sample_period=None, name=None, model_dir="."):
    catalogue = algorithm_catalogue()
    if algorithm not in catalogue:
        raise ValueError(f"Unknown algorithm '{algorithm}'")
    features = [f for f in features if f in df.columns]
    if not features:
        raise ValueError("Select at least one independent (input) parameter.")
    if target not in df.columns:
        raise ValueError(f"Target '{target}' is not in the data.")
    if target in features and horizon == 0:
        raise ValueError("The dependent parameter cannot also be an input unless the forecast horizon is ≥ 1.")
    lags, horizon = int(lags), int(horizon)

    df = df.copy()
    for c in features + [target]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    X, y, ts = build_dataset(df, features, target, lags, horizon)
    if len(y) < 50:
        raise ValueError(f"Only {len(y)} usable rows — collect at least 50 samples before training.")

    split = int(len(y) * (1 - test_fraction))  # chronological split: no future leakage
    X_tr, X_te, y_tr, y_te = X[:split], X[split:], y[:split], y[split:]
    spec = catalogue[algorithm]
    if spec.get("max_rows") and len(y_tr) > spec["max_rows"]:
        idx = np.linspace(0, len(y_tr) - 1, spec["max_rows"]).astype(int)
        X_tr, y_tr = X_tr[idx], y_tr[idx]

    pipe = Pipeline([("scale", StandardScaler()), ("model", spec["build"](len(features)))])
    t0 = time.time()
    pipe.fit(X_tr, y_tr)
    train_s = time.time() - t0
    pred = pipe.predict(X_te)

    rmse = float(np.sqrt(mean_squared_error(y_te, pred)))
    nz = np.abs(y_te) > 1e-9
    metrics = {
        "r2": round(float(r2_score(y_te, pred)), 4),
        "mae": round(float(mean_absolute_error(y_te, pred)), 4),
        "rmse": round(rmse, 4),
        "mape": round(float(np.mean(np.abs((y_te[nz] - pred[nz]) / y_te[nz])) * 100), 2) if nz.any() else None,
        "n_train": int(len(y_tr)), "n_test": int(len(y_te)), "train_seconds": round(train_s, 2),
    }
    step = max(1, len(y_te) // 400)
    test_plot = {"actual": np.round(y_te[::step], 4).tolist(), "predicted": np.round(pred[::step], 4).tolist()}

    created = time.strftime("%Y%m%d-%H%M%S")
    name = slug(name) if name else f"{algorithm}_{target}_h{horizon}_{created}"
    meta = {
        "name": name, "algorithm": algorithm, "algorithm_label": spec["label"],
        "target": target, "features": features, "lags": lags, "horizon": horizon,
        "sample_period": sample_period, "metrics": metrics,
        "importances": _importances(pipe, X.shape[1], features, lags),
        "created": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    joblib.dump({"pipeline": pipe, "meta": meta}, os.path.join(model_dir, name + ".joblib"))
    with open(os.path.join(model_dir, name + ".json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    return meta, test_plot


def list_models(model_dir):
    out = []
    for fn in sorted(os.listdir(model_dir)):
        if fn.endswith(".json"):
            try:
                with open(os.path.join(model_dir, fn), encoding="utf-8") as f:
                    out.append(json.load(f))
            except Exception:
                continue
    out.sort(key=lambda m: m.get("created", ""), reverse=True)
    return out


def delete_model(model_dir, name):
    name = slug(name)
    for ext in (".joblib", ".json"):
        p = os.path.join(model_dir, name + ext)
        if os.path.exists(p):
            os.remove(p)


class LivePredictor:
    """Holds the active model and predicts on every new sample."""

    def __init__(self, model_dir):
        self.model_dir = model_dir
        self.pipe = None
        self.meta = None
        self.history = []  # {"t": target timestamp, "made_at": ts, "value": prediction}

    def activate(self, name):
        if not name:
            self.pipe, self.meta, self.history = None, None, []
            return None
        bundle = joblib.load(os.path.join(self.model_dir, slug(name) + ".joblib"))
        self.pipe, self.meta, self.history = bundle["pipeline"], bundle["meta"], []
        return self.meta

    def predict(self, recent_rows, now, sample_period):
        if self.pipe is None:
            return None
        m = self.meta
        need = m["lags"] + 1
        if len(recent_rows) < need:
            return None
        df = pd.DataFrame(recent_rows[-need:])
        if any(f not in df.columns for f in m["features"]):
            return None
        X = make_features(df, m["features"], m["lags"]).iloc[[-1]]
        if X.isna().any(axis=None):
            return None
        value = float(self.pipe.predict(X.to_numpy(dtype=float))[0])
        target_t = now + m["horizon"] * (sample_period or 0)
        rec = {"t": target_t, "made_at": now, "value": round(value, 4)}
        self.history.append(rec)
        if len(self.history) > 5000:
            self.history = self.history[-5000:]
        return rec
