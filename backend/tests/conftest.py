import os


os.environ["SPJ_ALLOW_PLAINTEXT_DB"] = "1"
os.environ["SPJ_API_TOKEN"] = "test-api-token"
os.environ.pop("SPJ_DATABASE_KEY", None)
