"""Gunicorn settings for the containerized Sensor Suite application.

Timeout chain: the application keeps its 25-second upstream retrieval deadline,
90-day post-processing can add several seconds, Gunicorn allows 60 seconds per
worker request, and Nginx waits up to 70 seconds for the upstream response.
"""

import os

bind = "0.0.0.0:8000"
workers = int(os.environ.get("GUNICORN_WORKERS", "2"))
worker_class = "sync"
threads = int(os.environ.get("GUNICORN_THREADS", "1"))
timeout = int(os.environ.get("GUNICORN_TIMEOUT", "60"))
graceful_timeout = 30
keepalive = 5
worker_tmp_dir = "/tmp"

loglevel = "info"
accesslog = "-"
errorlog = "-"
capture_output = True

# The application never trusts client forwarding headers. Nginx is the only
# ingress and replaces forwarding headers before proxying to Gunicorn.
forwarded_allow_ips = ""

# Gunicorn 27 creates a control socket under $HOME by default. The container
# root filesystem is read-only and runtime socket control is not needed.
control_socket_disable = True

default_proc_name = "rmbl-sensor-suite"
