const performanceResourceLabels = {image: 'Images', json: 'JSON', script: 'JavaScript', style: 'CSS',
    font: 'Fonts', media: 'Media', other: 'Other resources'};
const compatibilityBrowserLabels = {chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', safari: 'Safari', safari_ios: 'Safari on iOS'};
const compatibility2025Baseline = {chrome: '132', edge: '132', firefox: '134', safari: '18.3', safari_ios: '18.3'};

function Options(){
    // Set all default values from getDefaultOptions
    Object.assign(this, getDefaultOptions());

    this.isSet = function(value){
        return value !== undefined && value !== NaN && value!=null;
    }

    this.setBooleanPropertyIfValid = function(propertyName, value){
        if(this.isSet(value)){
            this[propertyName] = value;
        }
    }

    this.setNumericPropertyIfValid = function(propertyName, value){
        if(this.isSet(value) && value >=0){
            this[propertyName] = value;
        }
    }
    this.setFilePropertyIfValid = function(propertyName, value){
        if(this.isSet(value)){
            // todo could filter out invalid file characters
            this[propertyName] = value;
        }
    }
}

/*
    Only set if value is valid, 
    if not then don't raise an error just don't set
*/
Options.prototype.setOnResizeEvent = function(value){
    this.setBooleanPropertyIfValid("onResizeEvent", value);
};
Options.prototype.setOnScrollEvent = function(value){
    this.setBooleanPropertyIfValid("onScrollEvent", value);
};
Options.prototype.setOnPageLoad = function(value){
    this.setBooleanPropertyIfValid("onPageLoad", value);
};
Options.prototype.setOnPageUpdated = function(value){
    this.setBooleanPropertyIfValid("onPageUpdated", value);
};
Options.prototype.setOnDoubleClickShot = function(value){
    this.setBooleanPropertyIfValid("onDoubleClickShot", value);
};
Options.prototype.setOnPostSubmit = function(value){
    this.setBooleanPropertyIfValid("onPostSubmit", value);
};
Options.prototype.setOnPageLoadDetectHtmlComments = function(value){
    this.setBooleanPropertyIfValid("onPageLoadDetectHtmlComments", value);
};
Options.prototype.setHtmlCommentsOutput = function(value){
    if (value === 'report' || value === 'notes') this.htmlCommentsOutput = value;
};
Options.prototype.setOnPageLoadAccessibilityReview = function(value){
    this.setBooleanPropertyIfValid('onPageLoadAccessibilityReview', value);
};
Options.prototype.setAccessibilityOutput = function(value){
    if (value === 'report' || value === 'notes') this.accessibilityOutput = value;
};
Options.prototype.setOnPageMutation = function(value){
    this.setBooleanPropertyIfValid("onPageMutation", value);
};
Options.prototype.setOnInputChanges = function(value){
    this.setBooleanPropertyIfValid("onInputChanges", value);
};
Options.prototype.setOnClickEvents = function(value){
    this.setBooleanPropertyIfValid("onClickEvents", value);
};
Options.prototype.setOnReportBrokenLinks = function(value){
    this.setBooleanPropertyIfValid("reportBrokenLinks", value);
};
Options.prototype.setReportBrokenLinksTimeoutMs = function(value){
    this.setNumericPropertyIfValid("reportBrokenLinksTimeoutMs", value);
};
Options.prototype.setReportBrokenLinksCheckDelayMs = function(value){
    this.setNumericPropertyIfValid("reportBrokenLinksCheckDelayMs", value);
};
Options.prototype.setOnReportBrokenImages = function(value){
    this.setBooleanPropertyIfValid("reportBrokenImages", value);
};
Options.prototype.setReportBrokenImagesTimeoutMs = function(value){
    this.setNumericPropertyIfValid("reportBrokenImagesTimeoutMs", value);
};
Options.prototype.setReportBrokenImagesCheckDelayMs = function(value){
    this.setNumericPropertyIfValid("reportBrokenImagesCheckDelayMs", value);
};
Options.prototype.setScrollingTimeoutMilliseconds = function(value){
    this.setNumericPropertyIfValid("scrolling_timeout_milliseconds", value);
}
Options.prototype.setResizeTimeoutMilliseconds = function(value){
    this.setNumericPropertyIfValid("resize_timeout_milliseconds", value);
}
Options.prototype.setFilePath = function(value){
    this.setFilePropertyIfValid("filepath", value);
}
Options.prototype.setFilePrefix = function(value){
    this.setFilePropertyIfValid("fileprefix", value);
}
Options.prototype.setSessionName = function(value){
    if(this.isSet(value) && value.length <= 20){
        this.sessionName = value;
    }
}

Options.prototype.setFolderStructure = function(value){
    if(value === "nested" || value === "flat"){
        this.folderStructure = value;
    }
}

function actionsHistoryLimit(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function getDefaultOptions() {
    return {
        engaged: false,
        sidepanelTheme: 'system',
        sidepanelTextSize: 'default',
        sidepanelTextScale: 100,
        limitObservedDomains: true,
        observedDomains: '',
        onScrollEvent: true,
        onResizeEvent: true,
        onPageLoad: true,
        onPageUpdated: false,
        onDoubleClickShot: true,
        onPostSubmit: false,
        onPageLoadDetectHtmlComments: false,
        htmlCommentsOutput: 'report',
        onPageLoadAccessibilityReview: false,
        accessibilityOutput: 'report',
        onPageLoadPerformanceReview: false,
        performanceResourceLimits: {},
        compatibilityBrowserVersions: {...compatibility2025Baseline},
        autoConsoleLogging: false,
        consoleOutput: 'report',
        autoTrafficMonitoring: false,
        trafficOutput: 'report',
        autoNetworkErrors: false,
        networkErrorsOutput: 'report',
        networkSlowRequestMs: 0,
        trafficIgnoredUrls: '',
        networkErrorsIgnoredUrls: '',
        onPageMutation: false,
        onInputChanges: true,
        onClickEvents: true,
        actionsHistoryLimit: null,
        reportBrokenLinks: false,
        brokenLinksOutput: 'report',
        reportBrokenLinksTimeoutMs: 10000,
        reportBrokenLinksCheckDelayMs: 1000,
        reportBrokenImages: false,
        brokenImagesOutput: 'report',
        reportBrokenImagesTimeoutMs: 10000,
        reportBrokenImagesCheckDelayMs: 1000,
        filepath: "observatron/",
        fileprefix: "obs_",
        sessionName: "",
        folderStructure: "flat",
        scrolling_timeout_milliseconds: 500,
        resize_timeout_milliseconds: 500
    };
}

function networkSlowRequestLimit(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function compatibilityTargets(versions = {}) {
    return Object.keys(compatibilityBrowserLabels).flatMap(name => {
        const version = versions?.[name];
        return typeof version === 'string' && /^[0-9]+(?:\.[0-9]+){0,2}$/.test(version) ? [{name, version}] : [];
    });
}

function observedHostname(url) {
    try {
        const page = new URL(url);
        return ['http:', 'https:'].includes(page.protocol) ? page.hostname.toLowerCase() : '';
    } catch {
        return '';
    }
}

function observedDomainPatterns(text = '') {
    return [...new Set(text.split(/\r?\n/).map(line => line.trim().toLowerCase()).filter(Boolean))];
}

function isPageInObservedScope(url, {limitObservedDomains = true, observedDomains = ''} = {}) {
    const host = observedHostname(url);
    return Boolean(host) && (!limitObservedDomains || observedDomainPatterns(observedDomains).some(pattern => host.includes(pattern)));
}

function migratePageReviewOptions(stored) {
    const {onPageLoadLogHtmlCommentsAsNotes: legacyAutoNotes, ...current} = stored || {};
    if (current.htmlCommentsOutput === undefined && legacyAutoNotes === true) {
        current.onPageLoadDetectHtmlComments = true;
        current.htmlCommentsOutput = 'notes';
    }
    if (current.brokenLinksOutput === undefined && current.reportBrokenLinks === true) current.brokenLinksOutput = 'notes';
    if (current.brokenImagesOutput === undefined && current.reportBrokenImages === true) current.brokenImagesOutput = 'notes';
    return current;
}
