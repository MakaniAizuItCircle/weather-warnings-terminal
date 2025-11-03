export interface CmsData {
    updated: string;
    warnings: string;
}

export interface WeatherWarningsXMLEntry {
    title: string;
    author?: { name: string };
    link: { "@_href": string };
    updated: string
}

export interface WeatherWarningsXMLExtra {
    url: string;
    updated: string;
}

export interface WarningsArrays {
    special_warnings: string[];
    warnings: string[];
    advisories: string[];
}
