-- Ideas have no titles: an idea is only its content.
UPDATE idea UNSET title;
REMOVE FIELD title ON idea;
