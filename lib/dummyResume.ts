import type { ResumeTemplateData } from "@/types";

export const DUMMY_RESUME: ResumeTemplateData = {
  "info": {
    "name": "Brandon Beaumont Harris",
    "title": "Senior Data / AI Engineer",
    "location": "Roebuck, South Carolina",
    "email": "breadharris17@gmail.com",
    "phone": "312-800-9515",
    "linkedin": ""
  },
  "summary": "Senior Data Engineer and Cloud Data Platform Architect with 12+ years of experience designing, modernizing, and scaling enterprise data ecosystems across financial services, healthcare, retail, and technology environments. Expert in building cloud-native lakehouse and warehouse architectures, real-time streaming pipelines, and AI/ML-ready data platforms using Azure, AWS, and open-source big data technologies. Proven track record delivering highly reliable, secure, and cost-optimized solutions that process terabytes of daily data while enabling analytics, reporting, and advanced machine learning use cases. Recognized for strong ownership, cross-functional collaboration, and translating complex business needs into production-grade technical systems.",
  "education": [
    {
      "degree": "Master of Science",
      "major": "Artificial Intelligence / Machine Learning",
      "school": "Florida State University",
      "startDate": "08/2012",
      "endDate": "05/2014",
      "summary": ""
    },
    {
      "degree": "Bachelor of Science",
      "major": "Computer Science",
      "school": "University of South Carolina",
      "startDate": "08/2008",
      "endDate": "05/2012",
      "summary": ""
    }
  ],
  "experience": [
    {
      "title": "Staff AI/ML Engineer",
      "company": "Meta",
      "location": "Remote",
      "startDate": "02/2025",
      "endDate": "Present",
      "descriptionLines": [
        "Led platform work for production ML systems serving high-traffic products.",
        "Owned model evaluation, rollout gates, and reliability standards across teams."
      ]
    },
    {
      "title": "Senior AI/ML Engineer",
      "company": "Meta",
      "location": "Remote",
      "startDate": "05/2022",
      "endDate": "02/2025",
      "descriptionLines": [
        "Built training and inference pipelines for ranking and recommendation models.",
        "Improved feature freshness and reduced training-to-serving skew."
      ]
    },
    {
      "title": "Senior Data Engineer",
      "company": "Informulate",
      "location": "Orlando, FL (Remote)",
      "startDate": "04/2022",
      "endDate": "11/2025",
      "descriptionLines": ["Architected enterprise-scale Azure Databricks lakehouse supporting 10–15TB+ daily ingestion across 40+ source systems.", "Designed Medallion (Bronze/Silver/Gold) architecture with Delta Lake ensuring reliability, lineage, and ACID compliance.", "Built high-performance PySpark transformations processing billions of records with partitioning and optimization strategies.", "Implemented near real-time streaming pipelines using Kafka and Spark Structured Streaming.", "Developed reusable ingestion frameworks supporting batch, CDC, API, and event-based sources.", "Migrated legacy SSIS/on-prem ETL to Azure-native pipelines reducing maintenance overhead by 60%.", "Established CI/CD workflows using GitHub Actions and Terraform.", "Automated infrastructure provisioning using IaC principles.", "Designed data quality checks including validation rules, anomaly detection, and SLA monitoring.", "Implemented Unity Catalog and Purview for governance and lineage.", "Partnered with Data Science teams to build feature stores and training datasets.", "Optimized Spark clusters reducing runtime by 40%.", "Performed cost optimization saving six-figure annual cloud spend.", "Created standardized logging and monitoring with Azure Monitor and Datadog.", "Led architecture reviews and mentored 6+ engineers.", "Collaborated with stakeholders to translate business requirements into scalable designs.", "Documented system architecture, runbooks, and operational playbooks."]
    },
    {
      "title": "Data Engineer",
      "company": "PivotXL",
      "location": "Spartanburg, SC (Hybrid)",
      "startDate": "06/2020",
      "endDate": "03/2022",
      "descriptionLines": ["Designed enterprise data warehouse using Kimball dimensional modeling.", "Integrated 20+ transactional systems including CRM, ERP, and loan servicing platforms.", "Built Azure Data Factory pipelines orchestrating ELT workflows.", "Implemented CDC-based incremental loads.", "Optimized indexing and partitioning cutting report runtimes by 50%.", "Designed secure RBAC and encryption standards.", "Migrated on-prem SQL servers to Azure managed services.", "Developed Power BI dashboards for executive leadership.", "Worked closely with compliance teams for SOX requirements.", "Provided production support and incident management.", "Authored documentation and operational knowledge base."]
    },
    {
      "title": "Data Engineer / BI Developer",
      "company": "QS/1",
      "location": "Spartanburg, SC (Onsite)",
      "startDate": "01/2017",
      "endDate": "05/2020",
      "descriptionLines": ["Designed and developed ETL pipelines across retail and healthcare clients.", "Built centralized data marts replacing siloed reporting.", "Implemented star and snowflake schemas.", "Developed SQL and Python transformations.", "Built Airflow DAGs for scheduling.", "Created dashboards in Tableau and Power BI.", "Migrated workloads to AWS S3/Redshift and Azure.", "Implemented data masking and security best practices.", "Provided architecture modernization consulting.", "Trained business users on BI tools."]
    },
    {
      "title": "Business Intelligence Developer / Data Analyst",
      "company": "External Software",
      "location": "Greenville, SC (Hybrid)",
      "startDate": "04/2014",
      "endDate": "12/2016",
      "descriptionLines": ["Developed SQL queries, stored procedures, and views.", "Built early-stage data warehouse consolidating business systems.", "Designed ETL processes and automated reporting.", "Created dashboards and ad-hoc analytics.", "Implemented slowly changing dimensions and historical tracking.", "Delivered KPIs for sales, operations, and finance teams.", "Provided production support and troubleshooting.", "Migrated legacy spreadsheets into structured databases.", "Built reusable transformation scripts."]
    }
  ],
  "skills": [
    {
      "category": "Programming & Scripting",
      "skills": ["Python", "SQL", "PySpark", "Scala", "Bash", "Shell", "REST APIs", "JSON", "YAML"]
    },
    {
      "category": "Big Data & Streaming",
      "skills": ["Apache Spark", "Kafka", "Databricks", "Structured Streaming", "Airflow", "Hadoop", "Hive", "Event Hubs", "Kinesis"]
    },
    {
      "category": "Databases",
      "skills": ["SQL Server", "PostgreSQL", "MySQL", "Snowflake", "Redshift", "BigQuery", "Cosmos DB", "MongoDB"]
    },
    {
      "category": "Cloud Platforms",
      "skills": ["Microsoft Azure", "AWS", "Google Cloud Platform", "Hybrid & On-Prem", "FinOps", "Cost Optimization"]
    },
    {
      "category": "Data Engineering & Architecture",
      "skills": ["Lakehouse", "Delta Lake", "Iceberg", "Medallion Architecture", "Data Mesh", "Kimball Modeling", "CDC", "Data Governance", "Metadata Management"]
    },
    {
      "category": "DevOps & Infrastructure",
      "skills": ["Terraform", "ARM/Bicep", "CloudFormation", "Docker", "Kubernetes", "CI/CD", "GitHub Actions", "Azure DevOps", "Jenkins", "Monitoring"]
    },
    {
      "category": "Analytics & AI/ML",
      "skills": ["Feature Engineering", "ML Pipelines", "MLOps", "Pandas", "NumPy", "Scikit-learn", "Power BI", "Tableau"]
    }
  ],
  "projects": [
    {
      "name": "Breesy AI – AI Calling Agent / Virtual Receptionist",
      "context": "Voice-driven AI customer experience platform for restoration and home service companies handling high-volume inbound calls.",
      "descriptionLines": [
        "Designed and implemented a voice-first AI platform to automate call intake, intent classification, and first notice of loss (FNOL) data capture for service businesses.",
        "Built a resilient Python Flask middleware layer between Twilio and VAPI to manage call lifecycle events, audio streaming, session state, retries, and fault tolerance.",
        "Implemented multi-agent LLM workflows for caller intent detection, structured data extraction, lead prioritization, and intelligent human escalation paths.",
        "Integrated Redis-backed session management to support concurrent call handling and stateful conversations under high call volume.",
        "Deployed containerized services to Google Cloud Run with autoscaling, environment isolation, and cost-aware runtime configuration.",
        "Integrated n8n automation workflows for post-call processing, CRM updates, lead routing, notifications, and downstream system synchronization.",
        "Designed PostgreSQL schemas for structured call metadata, transcripts, and audit logging to support analytics and operational reporting."
      ],
      "technologies": [
        "Python",
        "Flask",
        "Twilio",
        "VAPI",
        "LLMs (Grok, Gemini)",
        "PostgreSQL",
        "Redis",
        "Docker",
        "GCP Cloud Run",
        "n8n"
      ]
    },
    {
      "name": "Real-Time Data Processing Pipeline",
      "context": "Cloud-based streaming and batch data platform supporting operational analytics and reporting workloads.",
      "descriptionLines": [
        "Designed and implemented ETL and ELT pipelines for ingesting transactional data from multiple source systems into a centralized analytics environment.",
        "Built Apache Spark and PySpark jobs to process high-volume datasets with schema validation, data cleansing, and enrichment logic.",
        "Implemented Kafka-based event streaming to support near real-time data availability for downstream consumers.",
        "Orchestrated batch and streaming workflows using Apache Airflow with dependency management, retries, and SLA monitoring.",
        "Modeled analytical data structures using star schema and slowly changing dimensions to support historical reporting.",
        "Deployed workloads to cloud-managed environments with infrastructure defined using Terraform and CI/CD automation."
      ],
      "technologies": [
        "Apache Spark",
        "PySpark",
        "Kafka",
        "Airflow",
        "SQL",
        "PostgreSQL",
        "Snowflake",
        "Terraform",
        "Docker",
        "AWS"
      ]
    },
    {
      "name": "Internal API Platform",
      "context": "Service-oriented backend platform enabling secure data access across internal applications.",
      "descriptionLines": [
        "Designed and implemented RESTful APIs using Python and FastAPI to expose standardized data services across internal systems.",
        "Implemented authentication and authorization using OAuth2 and JWT to secure API endpoints.",
        "Built data access layers optimized for SQL-based relational databases with query performance tuning and indexing strategies.",
        "Integrated structured logging, metrics, and tracing to support observability and production troubleshooting.",
        "Containerized services and deployed them through CI/CD pipelines with automated testing and environment promotion."
      ],
      "technologies": [
        "Python",
        "FastAPI",
        "REST APIs",
        "OAuth2",
        "JWT",
        "PostgreSQL",
        "Docker",
        "GitHub Actions",
        "Prometheus",
        "Grafana"
      ]
    }
  ],
  "certifications": [
    {
      "name": "Microsoft Certified: Azure Data Engineer Associate",
      "issuer": "Microsoft",
      "date": "2022",
      "summary": ""
    },
    {
      "name": "Databricks Certified Data Engineer Associate",
      "issuer": "Databricks",
      "date": "2020",
      "summary": ""
    },
    {
      "name": "AWS Certified Data Engineer - Associate",
      "issuer": "Amazon Web Services",
      "date": "2023",
      "summary": ""
    }
  ]
}