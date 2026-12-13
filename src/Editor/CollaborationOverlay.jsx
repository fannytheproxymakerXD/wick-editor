import React from 'react';
import './collaboration-overlay.scss';

function CollaborationOverlay(props) {
  return (
    <div className="collaboration-overlay">
      <div className="collaboration-overlay__room">
        <span className="collaboration-overlay__status" />
        <span>{props.room.name}</span>
        {props.room.isCreator && props.peers.length === 0 &&
          <span className="collaboration-overlay__waiting">Waiting for people to join</span>}
        <span className="collaboration-overlay__count">
          {props.peers.length + 1}/5 animators
        </span>
      </div>
      {props.cursors.map(cursor =>
        <div
          className="collaboration-overlay__cursor"
          key={cursor.memberId}
          style={{ left: cursor.x, top: cursor.y, color: cursor.color }}
        >
          <span className="collaboration-overlay__cursor-icon">➤</span>
          <span className="collaboration-overlay__cursor-name" style={{ backgroundColor: cursor.color }}>
            {cursor.displayName}
          </span>
        </div>
      )}
    </div>
  );
}

export default CollaborationOverlay;
