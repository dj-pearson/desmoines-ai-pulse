# CatchDesMoines Event Crawler Docker Image
FROM python:3.11-slim

# Install system dependencies for Playwright/Chromium
RUN apt-get update && apt-get install -y \
    wget \
    gnupg \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libatspi2.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy requirements and install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Setup Crawl4AI and install Playwright browsers
RUN crawl4ai-setup || true
RUN playwright install chromium
RUN playwright install-deps chromium

# Copy crawler script and the stdlib helpers it imports
COPY catchdesmoines_crawler.py event_detail.py listing_update.py venue_match.py ./

# Default command
ENTRYPOINT ["python", "catchdesmoines_crawler.py"]
CMD ["--max-pages", "20"]
