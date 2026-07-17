from finagent.config import Settings
from finagent.data.demo import seed_demo_database
from finagent.db import Database

settings = Settings.from_env()
print(seed_demo_database(Database(settings.db_url)))
