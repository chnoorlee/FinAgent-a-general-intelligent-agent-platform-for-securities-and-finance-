import json

from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.pipelines.research import ResearchPipeline


def main() -> None:
    settings = Settings.from_env()
    result = ResearchPipeline(Repository(Database(settings.db_url)), settings).run()
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
